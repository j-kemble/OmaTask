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
        process.start("/usr/bin/node", QStringList{REPO "/service/dist/taskview.mjs"} + args);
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
    static QQuickItem *findCard(QQuickItem *root, const QString &id) {
        if (!root->isVisible())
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
    QPoint at(const QString &id, qreal x, qreal y) {
        QQuickItem *found = card(id);
        return found ? found->mapToScene({found->width() * x, found->height() * y}).toPoint() : QPoint();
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
        m_service.start("/usr/bin/node", {REPO "/service/dist/taskview-service.mjs"});
        QVERIFY(m_service.waitForStarted());
    }
    void stopService() {
        m_service.terminate();
        QVERIFY(m_service.waitForFinished(5000));
    }

private slots:
    void initTestCase() {
        QQuickStyle::setStyle("Material");
        m_env.insert("TASKVIEW_SOCKET", qEnvironmentVariable("E2E_SERVICE_SOCKET", m_dir.filePath("s.sock")));
        m_env.insert("TASKVIEW_DATA_DIR", m_dir.filePath("data"));
        m_env.insert("TASKVIEW_IMPORT_FROM", REPO "/service/test/sample-board.json");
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
        QTRY_VERIFY(card("T-1"));
        QTest::qWait(300);
    }

    void dragsToAnotherColumnBeforeACard() {
        QCOMPARE(column("in-progress"), QStringList({"T-6", "T-7"}));
        const QPoint from = at("T-1", 0.5, 0.5), to = at("T-7", 0.5, 0.2);
        QTest::mousePress(m_window, Qt::LeftButton, {}, from);
        moveTo(from, to);
        QTest::mouseRelease(m_window, Qt::LeftButton, {}, to);
        QTRY_COMPARE(column("in-progress"), QStringList({"T-6", "T-1", "T-7"}));
        QTRY_VERIFY(m_window->property("dragTask").isNull() || !m_window->property("dragTask").isValid());
    }

    void reordersInsideAColumn() {
        const QPoint from = at("T-3", 0.5, 0.5), to = at("T-4", 0.5, 0.95);
        QTest::mousePress(m_window, Qt::LeftButton, {}, from);
        moveTo(from, to);
        QTest::mouseRelease(m_window, Qt::LeftButton, {}, to);
        QTRY_COMPARE(column("todo"), QStringList({"T-4", "T-3", "T-5"}));
    }

    void showsWhatAnAgentDoes() {
        cli({"create", "Made by an agent", "--column", "review", "--as", "Agent"});
        QTRY_VERIFY(card("T-11"));
        cli({"move", "T-11", "todo", "--as", "Agent"});
        QTRY_VERIFY(card("T-11") && at("T-11", 0, 0).x() < at("T-6", 0, 0).x());
    }

    void survivesAnAgentChangingTheBoardDuringADrag() {
        QTest::qWait(300);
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
        QVERIFY(card("T-8"));
        startService();
        QTRY_VERIFY_WITH_TIMEOUT(m_backend->property("connected").toBool(), 15000);
        cli({"create", "After the restart", "--column", "review"});
        QTRY_VERIFY(card("T-13"));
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
