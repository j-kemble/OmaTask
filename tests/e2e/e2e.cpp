// Drives the real window with the mouse and keyboard while the real service and command run
// in a folder of their own.
#include <QtTest>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQmlError>
#include <QQuickItem>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QRegularExpression>

#include "backend.h"
#include "theme.h"
#include "translator.h"

class E2e : public QObject {
    Q_OBJECT
    QTemporaryDir m_dir;
    QProcessEnvironment m_env = QProcessEnvironment::systemEnvironment();
    QProcess m_service;
    std::unique_ptr<Translator> m_translator;
    std::unique_ptr<Theme> m_theme;
    std::unique_ptr<Backend> m_backend;
    std::unique_ptr<QQmlApplicationEngine> m_engine;
    QQuickWindow *m_window = nullptr;
    QStringList m_warnings;

    QString cli(const QStringList &args) {
        QProcess process;
        process.setProcessEnvironment(m_env);
        process.start("/usr/bin/node", QStringList{REPO "/service/dist/omatask.mjs"} + args);
        process.waitForFinished(10000);
        if (process.exitCode() != 0)
            qWarning() << args << process.readAllStandardError();
        return process.readAllStandardOutput();
    }
    QJsonObject board() { return QJsonDocument::fromJson(cli({"board"}).toUtf8()).object(); }
    QStringList column(const QString &id) {
        QStringList ids;
        const QJsonObject current = board();
        for (const QJsonValue value : current["tasks"].toArray()) {
            const QJsonObject task = value.toObject();
            if (task["columnId"].toString() == id && task["archivedAt"].isNull())
                ids << task["id"].toString();
        }
        return ids;
    }
    int columnIndex(const QString &id) {
        const QJsonArray cols = board()["columns"].toArray();
        for (int i = 0; i < cols.size(); ++i)
            if (cols[i].toObject()["id"].toString() == id)
                return i;
        return -1;
    }
    QString columnIdByName(const QString &name) {
        const QJsonArray cols = board()["columns"].toArray();
        for (const QJsonValue value : cols) {
            const QJsonObject col = value.toObject();
            if (col["name"].toString() == name)
                return col["id"].toString();
        }
        return {};
    }
    double fractionFor(const QString &colId) {
        const QVariantMap map = m_window->property("tiledWidthFractions").toMap();
        if (!map.contains(colId))
            return 0.5;
        const double v = map.value(colId).toDouble();
        return v > 0.0 ? v : 0.5;
    }
    static QQuickItem *findItem(QQuickItem *root, const QString &name) {
        if (!root)
            return nullptr;
        if (root->objectName() == name)
            return root;
        for (QQuickItem *child : root->childItems())
            if (QQuickItem *found = findItem(child, name))
                return found;
        return nullptr;
    }
    QQuickItem *tiledStrip() { return findItem(m_window->contentItem(), "tiledStrip"); }
    QQuickItem *findBoardColumn(const QString &id) {
        return findItem(m_window->contentItem(), "boardColumn_" + id);
    }
    bool isColumnVisibleInStrip(const QString &colId) {
        auto *strip = tiledStrip();
        auto *col = findBoardColumn(colId);
        if (!strip || !col || !col->isVisible())
            return false;
        const QRectF stripRect = strip->mapRectToScene(QRectF(0, 0, strip->width(), strip->height()));
        const QRectF colRect = col->mapRectToScene(QRectF(0, 0, col->width(), col->height()));
        return colRect.left() >= stripRect.left() - 2.0 && colRect.right() <= stripRect.right() + 2.0;
    }
    static QQuickItem *findCard(QQuickItem *root, const QString &id) {
        if (!root || !root->isVisible())
            return nullptr;
        if (QString(root->metaObject()->className()).startsWith("TaskCard")
            && root->property("task").toMap()["id"].toString() == id)
            return root;
        for (QQuickItem *child : root->childItems())
            if (QQuickItem *found = findCard(child, id))
                return found;
        return nullptr;
    }
    QQuickItem *card(const QString &id) { return findCard(m_window->contentItem(), id); }
    bool cardInViewport(const QString &id) {
        auto *strip = tiledStrip();
        auto *found = card(id);
        if (!strip || !found)
            return false;
        const QRectF stripRect = strip->mapRectToScene(QRectF(0, 0, strip->width(), strip->height()));
        const QPointF center = found->mapToScene(QPointF(found->width() * 0.5, found->height() * 0.5));
        return stripRect.contains(center);
    }
    QPoint at(const QString &id, qreal x, qreal y) {
        QQuickItem *found = card(id);
        return found ? found->mapToScene({found->width() * x, found->height() * y}).toPoint() : QPoint();
    }
    void focusColumnWithKeys(const QString &targetId) {
        const int targetIdx = columnIndex(targetId);
        QVERIFY2(targetIdx >= 0, qPrintable("Unknown column: " + targetId));
        for (int guard = 0; guard < 16; ++guard) {
            const QString currentId = m_window->property("focusedColumnId").toString();
            if (currentId == targetId)
                break;
            const int currentIdx = columnIndex(currentId);
            const Qt::Key key = currentIdx < targetIdx ? Qt::Key_Right : Qt::Key_Left;
            QTest::keyClick(m_window, key, Qt::ControlModifier | Qt::ShiftModifier);
            QTRY_VERIFY(m_window->property("focusedColumnId").toString() != currentId);
        }
        QCOMPARE(m_window->property("focusedColumnId").toString(), targetId);
    }
    void shrinkColumnToFraction(const QString &colId, double targetFraction) {
        focusColumnWithKeys(colId);
        for (int guard = 0; guard < 8 && fractionFor(colId) > targetFraction + 0.01; ++guard) {
            const double before = fractionFor(colId);
            QTest::keyClick(m_window, Qt::Key_Minus, Qt::ControlModifier | Qt::ShiftModifier);
            QTRY_VERIFY(fractionFor(colId) < before - 0.001);
        }
        QVERIFY2(qAbs(fractionFor(colId) - targetFraction) < 0.02,
                 qPrintable(QString("Expected %1 fraction ~%2, got %3")
                                .arg(colId).arg(targetFraction).arg(fractionFor(colId))));
    }
    void moveTo(QPoint from, QPoint to) {
        for (int step = 1; step <= 8; ++step)
            QTest::mouseMove(m_window, from + (to - from) * step / 8, 5);
        if (qEnvironmentVariableIsSet("E2E_TRACE"))
            qInfo() << from << to << m_window->property("dragTask").toMap()["id"]
                    << m_window->property("dropColumnId") << m_window->property("dropPlacement");
    }
    void startService() {
        m_service.setProcessEnvironment(m_env);
        m_service.start("/usr/bin/node", {REPO "/service/dist/omatask-service.mjs"});
        QVERIFY(m_service.waitForStarted());
    }
    void stopService() {
        m_service.terminate();
        QVERIFY(m_service.waitForFinished(5000));
    }

private slots:
    void initTestCase() {
        QQuickStyle::setStyle("Material");
        m_env.insert("OMATASK_SOCKET", qEnvironmentVariable("E2E_SERVICE_SOCKET", m_dir.filePath("s.sock")));
        m_env.insert("OMATASK_DATA_DIR", m_dir.filePath("data"));
        m_env.insert("OMATASK_IMPORT_FROM", REPO "/service/test/sample-board.json");
        startService();
        m_translator = std::make_unique<Translator>(m_dir.filePath("language"));
        QCoreApplication::installTranslator(m_translator.get());
        m_theme = std::make_unique<Theme>(m_dir.path());
        m_backend = std::make_unique<Backend>();
        m_backend->start(qEnvironmentVariable("E2E_APP_SOCKET", m_dir.filePath("s.sock")));
        if (qEnvironmentVariableIsSet("E2E_TRACE")) qInfo() << m_dir.path();
        QTRY_VERIFY_WITH_TIMEOUT(m_backend->loaded(), 10000);
        m_engine = std::make_unique<QQmlApplicationEngine>();
        connect(m_engine.get(), &QQmlEngine::warnings, this, [this](const QList<QQmlError> &errors) {
            for (const auto &error : errors)
                m_warnings << error.toString();
        });
        m_engine->rootContext()->setContextProperty("translator", m_translator.get());
        m_engine->rootContext()->setContextProperty("theme", m_theme.get());
        m_engine->rootContext()->setContextProperty("backend", m_backend.get());
        m_engine->load(QUrl("qrc:/Main.qml"));
        QVERIFY(!m_engine->rootObjects().isEmpty());
        m_window = qobject_cast<QQuickWindow *>(m_engine->rootObjects().first());
        QVERIFY(m_window);
        m_window->resize(1500, 900);
        QVERIFY(QTest::qWaitForWindowExposed(m_window));
        m_window->requestActivate();
        QVERIFY(QTest::qWaitForWindowActive(m_window));
        QTRY_VERIFY(card("T-1"));
        QTest::qWait(300);
    }

    void dragsToAnotherColumnBeforeACard() {
        QCOMPARE(column("in-progress"), QStringList({"T-6", "T-7"}));
        // Shrink backlog, todo, and in-progress to 1/3 width (484px each at 1500px window)
        // so all three fit side-by-side while remaining in 2-column task mode.
        shrinkColumnToFraction("backlog", 1.0 / 3.0);
        shrinkColumnToFraction("todo", 1.0 / 3.0);
        shrinkColumnToFraction("in-progress", 1.0 / 3.0);
        focusColumnWithKeys("backlog");
        QTRY_VERIFY(qAbs(tiledStrip()->property("contentX").toReal()) < 1.0);
        QTRY_VERIFY(cardInViewport("T-1") && cardInViewport("T-7"));
        auto *inProgCol = findBoardColumn("in-progress");
        QVERIFY(inProgCol);
        QCOMPARE(inProgCol->property("taskColumns").toInt(), 2);

        const QPoint from = at("T-1", 0.5, 0.5), to = at("T-7", 0.5, 0.2);
        QTest::mousePress(m_window, Qt::LeftButton, {}, from);
        moveTo(from, to);
        QTest::mouseRelease(m_window, Qt::LeftButton, {}, to);
        QTRY_COMPARE(column("in-progress"), QStringList({"T-6", "T-1", "T-7"}));
        QTRY_VERIFY(m_window->property("dragTask").isNull() || !m_window->property("dragTask").isValid());
    }

    void reordersInsideAColumn() {
        QTRY_VERIFY(cardInViewport("T-3") && cardInViewport("T-4"));
        auto *todoCol = findBoardColumn("todo");
        QVERIFY(todoCol);
        QCOMPARE(todoCol->property("taskColumns").toInt(), 2);

        const QPoint from = at("T-3", 0.5, 0.5), to = at("T-4", 0.5, 0.95);
        QTest::mousePress(m_window, Qt::LeftButton, {}, from);
        moveTo(from, to);
        QTest::mouseRelease(m_window, Qt::LeftButton, {}, to);
        QTRY_COMPARE(column("todo"), QStringList({"T-4", "T-3", "T-5"}));
    }

    void showsWhatAnAgentDoes() {
        cli({"create", "Made by an agent", "--column", "review", "--as", "Agent"});
        focusColumnWithKeys("review");
        QTRY_VERIFY(cardInViewport("T-11"));
        cli({"move", "T-11", "todo", "--as", "Agent"});
        focusColumnWithKeys("backlog");
        QTRY_VERIFY(cardInViewport("T-11") && cardInViewport("T-6") && at("T-11", 0, 0).x() < at("T-6", 0, 0).x());
    }

    void survivesAnAgentChangingTheBoardDuringADrag() {
        // Shrink the first four columns to 25% width (360px each at 1500px window)
        // so backlog, todo, in-progress, and review all fit side-by-side simultaneously.
        shrinkColumnToFraction("backlog", 0.25);
        shrinkColumnToFraction("todo", 0.25);
        shrinkColumnToFraction("in-progress", 0.25);
        shrinkColumnToFraction("review", 0.25);
        focusColumnWithKeys("backlog");
        QTRY_VERIFY(qAbs(tiledStrip()->property("contentX").toReal()) < 1.0);
        QTRY_VERIFY(cardInViewport("T-2") && cardInViewport("T-8"));

        const QPoint from = at("T-2", 0.5, 0.5), to = at("T-8", 0.5, 0.95);
        QTest::mousePress(m_window, Qt::LeftButton, {}, from);
        moveTo(from, (from + to) / 2);
        cli({"comment", "T-2", "Edited while it is dragged", "--as", "Agent"});
        QTest::qWait(300);
        moveTo((from + to) / 2, to);
        QTest::mouseRelease(m_window, Qt::LeftButton, {}, to);
        QTRY_COMPARE(column("review"), QStringList({"T-8", "T-2"}));
    }

    void addsATaskFromTheKeyboard() {
        QTest::keyClick(m_window, 'N');
        auto *dialog = m_window->findChild<QObject *>("quickAddDialog");
        QTRY_VERIFY(dialog->property("opened").toBool());
        for (const char letter : QByteArray("typed"))
            QTest::keyClick(m_window, letter);
        QTest::keyClick(m_window, Qt::Key_Return);
        QTRY_VERIFY(cli({"list", "--query", "typed"}).contains("typed"));
        QTRY_VERIFY(!dialog->property("visible").toBool());
    }

    void reconnectsAndShowsWhatChanged() {
        stopService();
        QTRY_VERIFY(!m_backend->property("connected").toBool());
        QTRY_VERIFY(cardInViewport("T-8"));
        startService();
        QTRY_VERIFY_WITH_TIMEOUT(m_backend->property("connected").toBool(), 15000);
        cli({"create", "After the restart", "--column", "review"});
        QTRY_VERIFY(cardInViewport("T-13"));
    }

    void createsColumnAndNavigatesTiledWindows() {
        QCOMPARE(m_window->property("viewMode").toInt(), 0);
        auto *strip = tiledStrip();
        QVERIFY(strip);

        auto *newColBtn = m_window->findChild<QObject *>("newColumnButton");
        QVERIFY(newColBtn);
        QMetaObject::invokeMethod(newColBtn, "clicked");

        auto *editor = m_window->findChild<QObject *>("columnEditor");
        QVERIFY(editor);
        QTRY_VERIFY(editor->property("opened").toBool());
        QTRY_VERIFY(m_window->property("textInputFocused").toBool());
        QTest::keyClick(m_window, 'q');
        QTest::keyClick(m_window, 'a');
        QTest::keyClick(m_window, Qt::Key_Return);
        QTRY_VERIFY(!editor->property("opened").toBool());
        QTRY_VERIFY(!m_window->property("typing").toBool());

        QString qaId;
        QTRY_VERIFY(!(qaId = columnIdByName("qa")).isEmpty());
        QTRY_COMPARE(m_window->property("focusedColumnId").toString(), qaId);
        QTRY_VERIFY(strip->property("contentX").toReal() > 0.0);
        QTRY_VERIFY(isColumnVisibleInStrip(qaId));

        QTest::keyClick(m_window, Qt::Key_Left, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(m_window->property("focusedColumnId").toString() != qaId);
        QTest::keyClick(m_window, Qt::Key_Right, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_COMPARE(m_window->property("focusedColumnId").toString(), qaId);

        auto *qaCol = findBoardColumn(qaId);
        QVERIFY(qaCol);
        const qreal startW = qaCol->width();
        QTest::keyClick(m_window, Qt::Key_Equal, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(qaCol->width() > startW);
        const qreal grownW = qaCol->width();
        QTest::keyClick(m_window, Qt::Key_Minus, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(qaCol->width() < grownW);
        QTRY_VERIFY(isColumnVisibleInStrip(qaId));

        focusColumnWithKeys("backlog");
        QTRY_VERIFY(qAbs(strip->property("contentX").toReal()) < 1.0);
    }

    void pausesAndResumesATask() {
        QString taskColumnId;
        for (const QJsonValue value : board()["tasks"].toArray()) {
            const QJsonObject task = value.toObject();
            if (task["id"].toString() == "T-1") {
                taskColumnId = task["columnId"].toString();
                break;
            }
        }
        QVERIFY(!taskColumnId.isEmpty());
        focusColumnWithKeys(taskColumnId);
        QTRY_VERIFY(cardInViewport("T-1"));

        auto *pauseBtn = findItem(m_window->contentItem(), "pauseTask_T-1");
        QVERIFY(pauseBtn);
        // Word-boundary / line-prefix match avoids matching T-10, T-11, T-12, T-13.
        const QRegularExpression t1Line(QStringLiteral("^- T-1 "), QRegularExpression::MultilineOption);
        const QRegularExpression t1PausedLine(QStringLiteral("^- T-1 .*\\[paused\\]"), QRegularExpression::MultilineOption);

        QVERIFY(card("T-1") && card("T-1")->opacity() > 0.9);
        QVERIFY(cli({"list"}).contains(t1Line));

        QMetaObject::invokeMethod(pauseBtn, "clicked");
        QTRY_VERIFY(card("T-1") && card("T-1")->opacity() < 0.6);
        QVERIFY(!cli({"list"}).contains(t1Line));
        QVERIFY(cli({"list", "--include-paused", "true"}).contains(t1PausedLine));
        QVERIFY(cli({"get", "T-1"}).contains("Status: paused"));

        pauseBtn = findItem(m_window->contentItem(), "pauseTask_T-1");
        QVERIFY(pauseBtn);
        QMetaObject::invokeMethod(pauseBtn, "clicked");
        QTRY_VERIFY(card("T-1") && card("T-1")->opacity() > 0.9);
        QVERIFY(cli({"list"}).contains(t1Line));
    }

    void cleanupTestCase() {
        m_engine.reset();
        m_backend.reset();
        stopService();
        QVERIFY2(m_warnings.isEmpty(), qPrintable(m_warnings.join('\n')));
    }
};

QTEST_MAIN(E2e)
#include "e2e.moc"
