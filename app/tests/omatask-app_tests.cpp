#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocalServer>
#include <QLocalSocket>
#include <QLockFile>
#include <QPointer>
#include <QQmlApplicationEngine>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQuickItem>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QTemporaryDir>
#include <QtTest>
#include <functional>
#include <memory>
#include <utility>

#include "backend.h"
#include "singleinstance.h"
#include "theme.h"
#include "translator.h"

namespace {

bool write(const QString &path, const QByteArray &contents) {
    QFile file(path);
    return file.open(QIODevice::WriteOnly) && file.write(contents) == contents.size();
}

int lines(const QString &path) {
    QFile file(path);
    return file.open(QIODevice::ReadOnly) ? file.readAll().count('\n') : 0;
}

QQuickItem *item(QQuickItem *from, const QString &name) {
    for (auto *child : from->childItems()) {
        if (child->objectName() == name)
            return child;
        if (auto *found = item(child, name))
            return found;
    }
    return nullptr;
}

QString fakeHyprctl(const QString &directory) {
    const QString command = directory + "/hyprctl";
    write(command, "#!/bin/bash\necho >> '" + directory.toUtf8() + "/calls'\ncat '" + directory.toUtf8()
                       + "/response.json'\n");
    QFile::setPermissions(command, QFile::ReadOwner | QFile::WriteOwner | QFile::ExeOwner);
    return command;
}

QJsonObject readCatalog(const QString &path) {
    QFile file(path);
    return file.open(QIODevice::ReadOnly) ? QJsonDocument::fromJson(file.readAll()).object() : QJsonObject();
}

QStringList placeholders(const QString &text) {
    static const QRegularExpression placeholder("%L?(?:[1-9][0-9]?|n)");
    QStringList found;
    for (auto it = placeholder.globalMatch(text); it.hasNext();)
        found << it.next().captured();
    found.sort();
    return found;
}

QMap<QString, bool> translatables(const QString &folder, QStringList *problems) {
    QMap<QString, bool> found;
    for (const QFileInfo &info : QDir(folder).entryInfoList({"*.qml", "*.js", "*.cpp", "*.h"}, QDir::Files)) {
        QFile file(info.filePath());
        if (!file.open(QIODevice::ReadOnly))
            continue;
        const QString code = QString::fromUtf8(file.readAll());
        qsizetype i = 0;
        auto literal = [&](QString *text) {
            const QChar quote = code[i++];
            for (; i < code.size() && code[i] != quote; ++i) {
                if (code[i] == '\\' && i + 1 < code.size()) {
                    const QChar escaped = code[++i];
                    const int digits = escaped == 'u' ? 4 : escaped == 'x' ? 2 : 0;
                    bool hex = false;
                    const ushort unit = code.mid(i + 1, digits).toUShort(&hex, 16);
                    if (digits && hex) {
                        *text += QChar(unit);
                        i += digits;
                    } else {
                        *text += escaped == 'n' ? QChar('\n') : escaped == 't' ? QChar('\t') : escaped;
                    }
                } else {
                    *text += code[i];
                }
            }
            ++i;
        };
        auto skipSpace = [&] {
            while (i < code.size() && code[i].isSpace())
                ++i;
        };
        while (i < code.size()) {
            const QChar c = code[i];
            if (code.mid(i, 2) == "//") {
                i = code.indexOf('\n', i);
                if (i < 0)
                    break;
            } else if (code.mid(i, 2) == "/*") {
                i = code.indexOf("*/", i + 2);
                if (i < 0)
                    break;
                i += 2;
            } else if (c == '"' || c == '\'') {
                QString skipped;
                literal(&skipped);
            } else if (c.isLetter() || c == '_') {
                const qsizetype start = i;
                while (i < code.size() && (code[i].isLetterOrNumber() || code[i] == '_'))
                    ++i;
                const QString word = code.mid(start, i - start);
                skipSpace();
                if ((word != "qsTr" && word != "tr") || i >= code.size() || code[i] != '(')
                    continue;
                ++i;
                skipSpace();
                if (i >= code.size() || (code[i] != '"' && code[i] != '\'')) {
                    *problems << info.fileName() + ": not a literal: " + code.mid(start, 40);
                    continue;
                }
                QString text;
                do {
                    literal(&text);
                    skipSpace();
                } while (i < code.size() && code[i] == '"');
                int depth = 0, commas = 0;
                while (i < code.size()) {
                    const QChar d = code[i];
                    if (d == '"' || d == '\'') {
                        QString skipped;
                        literal(&skipped);
                        continue;
                    }
                    if (d == '(' || d == '[' || d == '{')
                        ++depth;
                    else if ((d == ')' || d == ']' || d == '}') && depth-- == 0)
                        break;
                    else if (d == ',' && depth == 0)
                        ++commas;
                    ++i;
                }
                found[text] = found.value(text) || commas >= 2;
            } else {
                ++i;
            }
        }
    }
    return found;
}

QJsonObject sampleBoard(int rev = 1) {
    return QJsonObject{
        {"version", 1},
        {"id", "board-test-1"},
        {"revision", rev},
        {"notice", QJsonValue::Null},
        {"columns",
         QJsonArray{
             QJsonObject{{"id", "todo"}, {"formerIds", QJsonArray{}}, {"name", "To do"}, {"tone", "muted"}, {"done", false}, {"wipLimit", QJsonValue::Null}},
             QJsonObject{{"id", "in-progress"}, {"formerIds", QJsonArray{"wip"}}, {"name", "In progress"}, {"tone", "accent"}, {"done", false}, {"wipLimit", 3}},
             QJsonObject{{"id", "done"}, {"formerIds", QJsonArray{}}, {"name", "Done"}, {"tone", "success"}, {"done", true}, {"wipLimit", QJsonValue::Null}},
         }},
        {"priorities",
         QJsonArray{
             QJsonObject{{"id", "high"}, {"formerIds", QJsonArray{}}, {"name", "High"}, {"tone", "warning"}},
             QJsonObject{{"id", "low"}, {"formerIds", QJsonArray{}}, {"name", "Low"}, {"tone", "muted"}},
         }},
        {"projects",
         QJsonArray{
             QJsonObject{{"id", "proj-1"}, {"name", "OmaTask"}, {"path", "/tmp/omatask"}},
         }},
        {"tasks",
         QJsonArray{
             QJsonObject{
                 {"id", "T-1"},
                 {"title", "Build Qt Quick UI <img src=\"https://example.invalid/x\">"},
                 {"description", "Plain text safe description"},
                 {"columnId", "todo"},
                 {"priority", "high"},
                 {"labels", QJsonArray{"ui"}},
                 {"project", QJsonObject{{"id", "proj-1"}, {"name", "OmaTask"}}},
                 {"assignee", QJsonObject{{"kind", "agent"}, {"agentId", "terminal:claude"}, {"name", "Claude"}}},
                 {"dueDate", "2026-12-30"},
                 {"blockedBy", QJsonArray{}},
                 {"checklist", QJsonArray{QJsonObject{{"id", "c1"}, {"text", "Ship it"}, {"done", false}}}},
                 {"comments", QJsonArray{}},
                 {"activity", QJsonArray{}},
                 {"createdBy", QJsonObject{{"kind", "user"}, {"name", "You"}}},
                 {"createdAt", "2026-12-27T12:00:00Z"},
                 {"updatedAt", "2026-12-27T12:00:00Z"},
                 {"completedAt", QJsonValue::Null},
                 {"completedFrom", QJsonValue::Null},
                 {"archivedAt", QJsonValue::Null},
             },
         }},
        {"notes",
         QJsonArray{
             QJsonObject{
                 {"id", "N-1"},
                 {"title", "Architecture"},
                 {"body", "Standalone Qt Quick app."},
                 {"createdBy", QJsonObject{{"kind", "user"}, {"name", "You"}}},
                 {"createdAt", "2026-12-27T12:00:00Z"},
                 {"updatedBy", QJsonObject{{"kind", "user"}, {"name", "You"}}},
                 {"updatedAt", "2026-12-27T12:00:00Z"},
             },
         }},
    };
}

// Minimal Protocol 1 fake server for testing client/backend/window end-to-end.
class FakeService : public QObject {
    Q_OBJECT
public:
    explicit FakeService(const QString &sockPath, QObject *parent = nullptr) : QObject(parent) {
        QLocalServer::removeServer(sockPath);
        m_listening = m_server.listen(sockPath);
        connect(&m_server, &QLocalServer::newConnection, this, [this] {
            while (auto *sock = m_server.nextPendingConnection()) {
                m_clients << sock;
                connect(sock, &QLocalSocket::readyRead, this, [this, sock] {
                    while (sock->canReadLine())
                        handleRequest(sock, QJsonDocument::fromJson(sock->readLine()).object());
                });
                connect(sock, &QLocalSocket::disconnected, this, [this, sock] {
                    m_clients.removeAll(sock);
                    sock->deleteLater();
                });
            }
        });
    }

    bool isListening() const { return m_listening; }
    bool m_listening = false;

    ~FakeService() override {
        const auto clients = m_clients;
        m_clients.clear();
        for (auto *c : clients) {
            c->disconnect(this);
            c->abort();
        }
        m_server.close();
    }

    QJsonObject board = sampleBoard(1);
    QList<QJsonObject> receivedOps;
    QList<QJsonObject> receivedOrigins;
    QString refuseNextMessage;
    QString refuseNextCode = "refused";
    bool dropNextApplyBeforeReply = false;
    bool deferApplies = false; // never answers
    bool holdApplies = false;  // answers on release()

    void release() {
        holdApplies = false;
        const auto held = std::exchange(m_held, {});
        for (const auto &answer : held)
            answer();
    }

    QJsonObject find(const QString &list, const QString &id) const {
        for (const QJsonValue &value : board.value(list).toArray())
            if (value.toObject().value("id").toString() == id)
                return value.toObject();
        return {};
    }

    // Changes a task or note without telling the clients.
    void edit(const QString &list, const QString &id, const QJsonObject &values) {
        QJsonArray items = board.value(list).toArray();
        for (int i = 0; i < items.size(); ++i) {
            QJsonObject entry = items[i].toObject();
            if (entry.value("id").toString() != id)
                continue;
            for (auto it = values.begin(); it != values.end(); ++it)
                entry.insert(it.key(), it.value());
            items[i] = entry;
        }
        board.insert(list, items);
    }

    // Adds a copy of a task or note under another ID.
    void copy(const QString &list, const QString &id, const QString &newId, const QJsonObject &values) {
        QJsonArray items = board.value(list).toArray();
        QJsonObject entry = find(list, id);
        entry.insert("id", newId);
        items.append(entry);
        board.insert(list, items);
        edit(list, newId, values);
    }

    void pushBoard(const QJsonObject &change = {}) {
        QJsonObject ev{{"event", "board"},
                       {"data", QJsonObject{{"board", board},
                                            {"session", QJsonObject{{"id", "sess-1"}, {"loadedRevision", 1}}},
                                            {"change", change.isEmpty() ? QJsonValue::Null : QJsonValue(change)}}}};
        const QByteArray line = QJsonDocument(ev).toJson(QJsonDocument::Compact) + '\n';
        for (auto *c : m_clients) {
            c->write(line);
            c->flush();
        }
    }

    void closeAll() {
        for (auto *c : m_clients)
            c->disconnectFromServer();
    }

private:
    void sendReply(QLocalSocket *sock, const QJsonValue &id, const QJsonObject &body) {
        QJsonObject msg = body;
        msg.insert("id", id);
        sock->write(QJsonDocument(msg).toJson(QJsonDocument::Compact) + '\n');
        sock->flush();
    }

    void handleRequest(QLocalSocket *sock, const QJsonObject &req) {
        const QJsonValue id = req.value("id");
        const QString method = req.value("method").toString();
        const QJsonObject params = req.value("params").toObject();

        if (method == "hello") {
            sendReply(sock, id,
                      QJsonObject{{"result", QJsonObject{{"protocol", 1},
                                                         {"version", "0.1.0"},
                                                         {"session", QJsonObject{{"id", "sess-1"}, {"loadedRevision", 1}}},
                                                         {"dataDir", "/tmp/fake"}}}});
        } else if (method == "subscribe") {
            sendReply(sock, id, QJsonObject{{"result", QJsonObject{{"topics", params.value("topics")}}}});
            pushBoard();
        } else if (method == "apply") {
            const QJsonObject op = params.value("op").toObject();
            receivedOps << op;
            receivedOrigins << params.value("origin").toObject();
            if (deferApplies)
                return;
            if (holdApplies) {
                m_held << [this, client = QPointer<QLocalSocket>(sock), id, op] {
                    if (client)
                        answerApply(client.data(), id, op);
                };
                return;
            }
            if (dropNextApplyBeforeReply) {
                dropNextApplyBeforeReply = false;
                sock->disconnectFromServer();
                return;
            }
            answerApply(sock, id, op);
        }
    }

    void refuse(QLocalSocket *sock, const QJsonValue &id, const QString &code, const QString &message) {
        sendReply(sock, id, QJsonObject{{"error", QJsonObject{{"code", code}, {"message", message}}}});
    }

    void answerApply(QLocalSocket *sock, const QJsonValue &id, const QJsonObject &op) {
        if (!refuseNextMessage.isEmpty()) {
            refuse(sock, id, refuseNextCode, std::exchange(refuseNextMessage, QString()));
            return;
        }
        const QString type = op.value("type").toString();
        const QString taskId = op.value("taskId").toString();
        const bool isNote = type == "note.update";
        const QString list = isNote ? "notes" : "tasks";
        const QString itemId = isNote ? op.value("noteId").toString() : taskId;
        const QJsonObject expect = op.value("expect").toObject();
        for (auto it = expect.begin(); it != expect.end(); ++it) {
            if (find(list, itemId).value(it.key()) != it.value()) {
                refuse(sock, id, "refused", "The " + it.key() + " changed while you were editing it");
                return;
            }
        }

        const int nextRev = board.value("revision").toInt() + 1;
        board.insert("revision", nextRev);
        QJsonArray taskIds;
        if (type == "task.create") {
            QJsonArray tasks = board.value("tasks").toArray();
            const QString newId = QString("T-%1").arg(tasks.size() + 1);
            QJsonObject t = op.value("fields").toObject();
            t.insert("id", newId);
            t.insert("columnId", op.value("columnId").toString("todo"));
            t.insert("priority", t.value("priority").toString("none"));
            t.insert("labels", t.value("labels").toArray());
            t.insert("blockedBy", QJsonArray{});
            t.insert("checklist", QJsonArray{});
            t.insert("comments", QJsonArray{});
            t.insert("activity", QJsonArray{});
            t.insert("createdAt", "2026-12-27T12:05:00Z");
            t.insert("updatedAt", "2026-12-27T12:05:00Z");
            tasks.prepend(t);
            board.insert("tasks", tasks);
            taskIds.append(newId);
        } else if (type == "task.move") {
            edit("tasks", taskId, {{"columnId", op.value("columnId")}});
            taskIds.append(taskId);
        } else if (type == "task.update") {
            edit("tasks", taskId, op.value("fields").toObject());
            taskIds.append(taskId);
        } else if (type == "note.update") {
            for (const QString field : {"title", "body"})
                if (op.contains(field))
                    edit("notes", itemId, {{field, op.value(field)}});
        } else if (type == "comment.add") {
            QJsonArray comments = find("tasks", taskId).value("comments").toArray();
            comments.append(QJsonObject{{"id", QString("m%1").arg(nextRev)},
                                        {"author", QJsonObject{{"kind", "user"}, {"name", "You"}}},
                                        {"body", op.value("body")},
                                        {"at", "2026-12-27T12:06:00Z"}});
            edit("tasks", taskId, {{"comments", comments}});
            taskIds.append(taskId);
        } else if (type == "task.delete") {
            taskIds = op.value("taskIds").toArray();
            QJsonArray kept;
            for (const QJsonValue &task : board.value("tasks").toArray())
                if (!taskIds.contains(task.toObject().value("id")))
                    kept.append(task);
            board.insert("tasks", kept);
        }
        sendReply(sock, id, QJsonObject{{"result", QJsonObject{{"revision", nextRev}, {"taskIds", taskIds}}}});
        pushBoard(QJsonObject{{"taskIds", taskIds}, {"noteIds", QJsonArray{}}, {"byAgent", QJsonArray{}}});
    }

    QLocalServer m_server;
    QList<QLocalSocket *> m_clients;
    QList<std::function<void()>> m_held;
};

// A backend and the service it talks to.
struct Connected {
    QTemporaryDir dir;
    FakeService service{dir.filePath("omatask.sock")};
    Backend backend;

    bool start() {
        backend.start(dir.filePath("omatask.sock"));
        return QTest::qWaitFor([this] { return backend.loaded(); });
    }
    bool goOffline() {
        service.closeAll();
        return QTest::qWaitFor([this] { return !backend.connected(); });
    }
    QString saved(const QString &list, const QString &id, const QString &field) const {
        return service.find(list, id).value(field).toString();
    }
    QString drafted(const QString &kind, const QString &id, const QString &field, const QString &key = "text") const {
        return backend.draft(kind, id, field).value(key).toString();
    }
};

// The real window. Make it after its backend, so that it goes first.
struct Window {
    Translator translator;
    Theme theme;
    QStringList warnings;
    QQmlApplicationEngine engine;
    QQuickWindow *window = nullptr;

    explicit Window(Connected &app) : translator(app.dir.path() + "/language"), theme(app.dir.path()) {
        QCoreApplication::installTranslator(&translator);
        QObject::connect(&engine, &QQmlEngine::warnings, &engine, [this](const QList<QQmlError> &errors) {
            for (const auto &error : errors)
                warnings << error.toString();
        });
        engine.rootContext()->setContextProperty("translator", &translator);
        engine.rootContext()->setContextProperty("theme", &theme);
        engine.rootContext()->setContextProperty("backend", &app.backend);
        engine.load(QUrl("qrc:/Main.qml"));
        if (!engine.rootObjects().isEmpty())
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
    }
    ~Window() { QCoreApplication::removeTranslator(&translator); }

    bool isShown() { return window && QTest::qWaitForWindowExposed(window); }
    QObject *find(const QString &name) const { return window->findChild<QObject *>(name); }
    QString text(const QString &name) const {
        const QObject *found = find(name);
        return found ? found->property("text").toString() : QString("(no %1)").arg(name);
    }
    bool type(const QString &name, const QString &text) const {
        QObject *found = find(name);
        return found && found->setProperty("text", text);
    }
    bool click(const QString &name) const {
        QObject *found = find(name);
        return found && found->property("enabled").toBool() && QMetaObject::invokeMethod(found, "clicked");
    }
    bool isOpen(const QString &name) const {
        const QObject *found = find(name);
        return found && found->property("opened").toBool();
    }
};

} // namespace

class OmaTaskTests : public QObject {
    Q_OBJECT

private slots:
    void initTestCase() {
        QQuickStyle::setStyle("Material");
        // Several tests open and close a window.
        QGuiApplication::setQuitOnLastWindowClosed(false);
    }

    void protocolConnectsSubscribesAndAppliesOps() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("omatask.sock");
        FakeService service(sock);

        Backend backend;
        backend.start(sock);
        QTRY_VERIFY(backend.connected());
        QTRY_VERIFY(backend.loaded());
        QCOMPARE(backend.boardId(), QString("board-test-1"));
        QCOMPARE(backend.columns().size(), 3);
        QCOMPARE(backend.openCount(), 1);
        // Lookup by formerId resolves renamed column.
        QCOMPARE(backend.columnById("wip").value("id").toString(), QString("in-progress"));

        // Create a task over the wire protocol.
        backend.createTask("Wire protocol task", "todo", "Body", "high", "proj-1");
        QTRY_COMPARE(backend.openCount(), 2);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("task.create"));

        // Move task optimistically and confirm via server event.
        backend.moveTask("T-1", "in-progress", "top");
        QCOMPARE(backend.taskById("T-1").value("columnId").toString(), QString("in-progress"));
        QTRY_COMPARE(service.receivedOps.last().value("type").toString(), QString("task.move"));
        QTRY_COMPARE(backend.revision(), 3);

        // Agent-change highlight arrives in board event.
        service.board.insert("revision", 4);
        service.pushBoard(QJsonObject{{"taskIds", QJsonArray{"T-1"}}, {"noteIds", QJsonArray{}}, {"byAgent", QJsonArray{"T-1"}}});
        QTRY_VERIFY(backend.highlightedIds().contains("T-1"));

        // An edit that started from a text that is no longer saved surfaces a conflict.
        backend.saveDraft("task", "T-1", "title", "My title", "Old title");
        QTRY_VERIFY(!backend.conflict().isEmpty());
        QCOMPARE(backend.conflict().value("id").toString(), QString("T-1"));
        QCOMPARE(backend.conflict().value("localValue").toString(), QString("My title"));
        backend.clearConflict();
        QVERIFY(backend.conflict().isEmpty());
        QCOMPARE(backend.unsavedCount(), 0);

        // Disconnecting preserves the last loaded board in read-only mode.
        service.closeAll();
        QTRY_VERIFY(!backend.connected());
        QVERIFY(backend.loaded());
        QCOMPARE(backend.tasks().size(), 2);
    }

    void retriesInFlightApplyWithSameOriginAfterReconnect() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("omatask.sock");
        FakeService service(sock);

        Backend backend;
        backend.start(sock);
        QTRY_VERIFY(backend.loaded());

        service.dropNextApplyBeforeReply = true;
        backend.createTask("Survives reconnect", "todo");

        // The first send drops before reply; after reconnect it must resend with the exact same mutationId.
        QTRY_VERIFY_WITH_TIMEOUT(service.receivedOps.size() >= 2, 4000);
        QCOMPARE(service.receivedOps[0].value("type").toString(), QString("task.create"));
        QCOMPARE(service.receivedOps[1].value("type").toString(), QString("task.create"));
        const QString id0 = service.receivedOrigins[0].value("mutationId").toString();
        const QString id1 = service.receivedOrigins[1].value("mutationId").toString();
        QVERIFY(!id0.isEmpty());
        QCOMPARE(id0, id1);
        QTRY_COMPARE(backend.openCount(), 2);
    }

    void retriesPendingAppliesInSendOrder() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("omatask.sock");
        FakeService service(sock);
        Backend backend;
        backend.start(sock);
        QTRY_VERIFY(backend.loaded());

        service.deferApplies = true;
        for (int i = 0; i < 8; ++i)
            backend.createTask(QString("Task %1").arg(i), "todo");
        QTRY_COMPARE(service.receivedOps.size(), 8);
        service.deferApplies = false;
        service.closeAll();
        QTRY_COMPARE_WITH_TIMEOUT(service.receivedOps.size(), 16, 4000);
        QCOMPARE(service.receivedOps.mid(8), service.receivedOps.mid(0, 8));
        QCOMPARE(service.receivedOrigins.mid(8), service.receivedOrigins.mid(0, 8));
    }

    void aRefusedTextStaysADraftWithoutAConflict() {
        Connected app;
        QVERIFY(app.start());
        const QString base = app.saved("tasks", "T-1", "description");
        app.service.refuseNextMessage = "The description is too long";
        app.backend.saveDraft("task", "T-1", "description", "Mine", base);
        QTRY_COMPARE(app.drafted("task", "T-1", "description", "error"), QString("The description is too long"));
        QCOMPARE(app.drafted("task", "T-1", "description"), QString("Mine"));
        QVERIFY(app.backend.conflict().isEmpty());

        // Another board does not make it a conflict either, and does not send it again.
        app.service.board.insert("revision", 2);
        app.service.pushBoard();
        QTRY_COMPARE(app.backend.revision(), 2);
        QVERIFY(app.backend.conflict().isEmpty());
        QCOMPARE(app.service.receivedOps.size(), 1);

        app.backend.saveDraft("task", "T-1", "description", "Shorter", base);
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.saved("tasks", "T-1", "description"), QString("Shorter"));
    }

    void aStaleTextIsAConflictAndKeepMineIsStillGuarded() {
        Connected app;
        QVERIFY(app.start());
        const QString base = app.saved("notes", "N-1", "body");
        // The refusal arrives before the board that explains it.
        app.service.edit("notes", "N-1", {{"body", "Theirs"}});
        app.backend.saveDraft("note", "N-1", "body", "Mine", base);
        QTRY_VERIFY(!app.drafted("note", "N-1", "body", "error").isEmpty());
        QVERIFY(app.backend.conflict().isEmpty());
        app.service.pushBoard();
        QTRY_COMPARE(app.backend.conflict().value("remoteValue").toString(), QString("Theirs"));
        QCOMPARE(app.backend.conflict().value("localValue").toString(), QString("Mine"));
        QVERIFY(!app.backend.conflict().value("missing").toBool());

        app.backend.resolveConflictKeepMine();
        QVERIFY(app.backend.conflict().isEmpty());
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.service.receivedOps.last().value("expect").toObject().value("body").toString(), QString("Theirs"));
        QCOMPARE(app.saved("notes", "N-1", "body"), QString("Mine"));
    }

    void textTypedWhileASaveIsPendingIsKept() {
        Connected app;
        QVERIFY(app.start());
        const QString base = app.saved("notes", "N-1", "body");
        app.service.holdApplies = true;
        app.backend.saveDraft("note", "N-1", "body", "one", base);
        QTRY_COMPARE(app.service.receivedOps.size(), 1);
        app.backend.stashDraft("note", "N-1", "body", "one two", base);
        app.service.release();
        QTRY_COMPARE(app.drafted("note", "N-1", "body", "base"), QString("one"));
        QCOMPARE(app.drafted("note", "N-1", "body"), QString("one two"));

        // One that was to be saved goes out after the first, from the text that the first saved.
        app.service.holdApplies = true;
        app.backend.saveDraft("note", "N-1", "body", "one two", "one");
        QTRY_COMPARE(app.service.receivedOps.size(), 2);
        app.backend.saveDraft("note", "N-1", "body", "one two three", "one");
        QCOMPARE(app.service.receivedOps.size(), 2);
        app.service.release();
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.service.receivedOps.size(), 3);
        QCOMPARE(app.service.receivedOps.last().value("expect").toObject().value("body").toString(), QString("one two"));
        QCOMPARE(app.saved("notes", "N-1", "body"), QString("one two three"));
        QVERIFY(app.backend.conflict().isEmpty());
    }

    void aDraftSavedOfflineIsSentAfterAReconnect() {
        Connected app;
        QVERIFY(app.start());
        QVERIFY(app.goOffline());
        app.backend.saveDraft("task", "T-1", "title", "Offline title", app.saved("tasks", "T-1", "title"));
        QVERIFY(!app.drafted("task", "T-1", "title", "error").isEmpty());
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.saved("tasks", "T-1", "title"), QString("Offline title"));
    }

    void aDraftNeverGoesToAnotherItemWithItsId() {
        for (const bool sameBoard : {true, false}) {
            Connected app;
            QVERIFY(app.start());
            QVERIFY(app.goOffline());
            app.backend.saveDraft("note", "N-1", "body", "Mine", app.saved("notes", "N-1", "body"));
            app.backend.stashDraft("task", "T-1", "comment", "For the old task", "");
            // Only what tells the items apart differs. The texts are the same, so `expect` would not help.
            if (sameBoard) {
                app.service.edit("notes", "N-1", {{"createdAt", "2026-12-28T09:00:00Z"}});
                app.service.edit("tasks", "T-1", {{"createdAt", "2026-12-28T09:00:00Z"}});
            } else {
                app.service.board.insert("id", "board-test-2");
            }

            QTRY_VERIFY(app.backend.conflict().value("missing").toBool());
            QCOMPARE(app.backend.conflict().value("localValue").toString(), QString("Mine"));
            // The editors of the new items do not get the old text, and no request brings it there.
            QVERIFY(app.backend.draft("note", "N-1", "body").isEmpty());
            QVERIFY(app.backend.draft("task", "T-1", "comment").isEmpty());
            app.backend.sendComment("T-1");
            app.backend.resolveConflictKeepMine();
            app.backend.clearConflict();
            QCOMPARE(app.backend.conflict().value("localValue").toString(), QString("For the old task"));
            app.backend.clearConflict();
            QCOMPARE(app.backend.unsavedCount(), 0);
            QTest::qWait(50);
            QVERIFY(app.service.receivedOps.isEmpty());
        }
    }

    void aCommentThatFailsComesBack() {
        Connected app;
        QVERIFY(app.start());
        app.service.refuseNextCode = "internal";
        app.service.refuseNextMessage = "The disk is full";
        app.backend.stashDraft("task", "T-1", "comment", "Hello ", "");
        app.backend.sendComment("T-1");
        QTRY_COMPARE(app.drafted("task", "T-1", "comment", "error"), QString("The disk is full"));
        QCOMPARE(app.drafted("task", "T-1", "comment"), QString("Hello"));
        QVERIFY(app.backend.conflict().isEmpty());

        app.backend.sendComment("T-1");
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.service.find("tasks", "T-1").value("comments").toArray().size(), 1);
        QCOMPARE(app.service.receivedOps.last().value("body").toString(), QString("Hello"));
    }

    void createTaskReportsHowItWent() {
        Connected app;
        QVERIFY(app.start());
        QSignalSpy finished(&app.backend, &Backend::taskCreateFinished);
        const int first = app.backend.createTask("One", "todo");
        QVERIFY(first > 0);
        QTRY_COMPARE(finished.size(), 1);
        QCOMPARE(finished[0][0].toInt(), first);
        QVERIFY(finished[0][1].toBool());

        // Offline, the answer is known at once, but must not come before the token.
        QVERIFY(app.goOffline());
        const int second = app.backend.createTask("Two", "todo");
        QCOMPARE(finished.size(), 1);
        QTRY_COMPARE(finished.size(), 2);
        QCOMPARE(finished[1][0].toInt(), second);
        QVERIFY(!finished[1][1].toBool());
        QVERIFY(!finished[1][2].toString().isEmpty());
    }

    void columnPriorityAndProjectOpsSendCorrectWirePayloads() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("omatask.sock");
        FakeService service(sock);

        Backend backend;
        backend.start(sock);
        QTRY_VERIFY(backend.loaded());

        backend.createColumn("Review", "purple", false, 4);
        QTRY_COMPARE(service.receivedOps.size(), 1);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("column.create"));
        QCOMPARE(service.receivedOps.last().value("wipLimit").toInt(), 4);

        backend.updateColumn("todo", "Backlog", "blue", false, 0);
        QTRY_COMPARE(service.receivedOps.size(), 2);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("column.update"));
        QVERIFY(service.receivedOps.last().value("wipLimit").isNull());

        backend.moveColumn("done", 1);
        QTRY_COMPARE(service.receivedOps.size(), 3);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("column.move"));
        QCOMPARE(service.receivedOps.last().value("index").toInt(), 1);

        backend.createPriority("Urgent", "danger");
        QTRY_COMPARE(service.receivedOps.size(), 4);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("priority.create"));

        backend.updatePriority("high", "Critical", "orange");
        QTRY_COMPARE(service.receivedOps.size(), 5);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("priority.update"));

        backend.movePriority("low", 0);
        QTRY_COMPARE(service.receivedOps.size(), 6);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("priority.move"));

        backend.deletePriority("low", "none");
        QTRY_COMPARE(service.receivedOps.size(), 7);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("priority.delete"));
        QCOMPARE(service.receivedOps.last().value("moveTasksTo").toString(), QString("none"));

        backend.createProject("Website", "/tmp/site");
        QTRY_COMPARE(service.receivedOps.size(), 8);
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("project.create"));
        QCOMPARE(service.receivedOps.last().value("path").toString(), QString("/tmp/site"));
    }

    void singleInstanceForwardsCommands() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("app.sock");
        SingleInstance primary(sock);
        QVERIFY(primary.listen());

        QStringList received;
        connect(&primary, &SingleInstance::commandReceived, this, [&](const QString &cmd) { received << cmd; });

        SingleInstance secondary(sock);
        QVERIFY(secondary.tryForward("task:T-12"));
        QTRY_COMPARE(received, QStringList{"task:T-12"});
        QVERIFY(!secondary.listen());
        QVERIFY(secondary.tryForward("show"));
        QTRY_COMPARE(received.last(), QString("show"));
    }

    void singleInstanceWaitsForAnotherStart() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("app.sock");
        QLockFile otherStart(sock + ".lock");
        QVERIFY(otherStart.tryLock());
        SingleInstance late(sock);
        QVERIFY(!late.listen());
        QVERIFY(!QFile::exists(sock));
        otherStart.unlock();
        QVERIFY(late.listen());
    }

    void singleInstancePreservesFileAndDirectoryPermissions() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("app.sock");
        const auto permissions = QFile::ReadOwner | QFile::WriteOwner | QFile::ExeOwner | QFile::ExeGroup;
        QVERIFY(QFile::setPermissions(dir.path(), permissions));
        QVERIFY(write(sock, "keep me"));
        SingleInstance primary(sock);
        QVERIFY(!primary.listen());
        QFile file(sock);
        QVERIFY(file.open(QIODevice::ReadOnly));
        QCOMPARE(file.readAll(), QByteArray("keep me"));
        QVERIFY(QFile::permissions(dir.path()).testFlag(QFile::ExeGroup));
        file.close();
        QVERIFY(file.remove());
        QVERIFY(primary.listen());
        QVERIFY(QFile::permissions(dir.path()).testFlag(QFile::ExeGroup));
    }

    void themeFallsBack() {
        QTemporaryDir dir;
        Theme theme(dir.path());
        QCOMPARE(theme.accent(), QColor("#FFD60A"));
        QCOMPARE(theme.accentForeground(), QColor("black"));
        QVERIFY(!theme.light());
        QCOMPARE(theme.radius(), 0);
    }

    void themeReadsThePalette() {
        QTemporaryDir dir;
        QVERIFY(QDir(dir.path()).mkpath("theme"));
        QVERIFY(write(dir.path() + "/theme/colors.toml", "mode = \"light\"\n"
                                                         "theme_type = \"dark\"\n"
                                                         "accent = \"#112233\"\n"
                                                         "bg = #fafafa # paper\n"
                                                         "foreground = '#202020'\n"
                                                         "color1 = \"#aa0000\"\n"));

        Theme theme(dir.path());
        QCOMPARE(theme.accent(), QColor("#112233"));
        QCOMPARE(theme.accentForeground(), QColor("white"));
        QCOMPARE(theme.background(), QColor("#fafafa"));
        QCOMPARE(theme.foreground(), QColor("#202020"));
        QCOMPARE(theme.colors().value("red").value<QColor>(), QColor("#aa0000"));
        QVERIFY(theme.light());
    }

    void themeAsksHyprlandAgainOnlyWhenItReloads() {
        QTemporaryDir dir, hypr;
        const QString command = fakeHyprctl(hypr.path());
        QVERIFY(write(hypr.filePath("response.json"), "{\"int\":4}"));
        QLocalServer events;
        QVERIFY(events.listen(hypr.filePath("events.sock")));

        Theme theme(dir.path(), nullptr, command, events.fullServerName());
        QTRY_VERIFY(events.hasPendingConnections());
        QLocalSocket *hyprland = events.nextPendingConnection();
        QTRY_COMPARE(lines(hypr.filePath("calls")), 2);
        QTRY_COMPARE(theme.radius(), 4);

        QVERIFY(write(hypr.filePath("response.json"), "{\"int\":10}"));
        QTest::qWait(300);
        QCOMPARE(lines(hypr.filePath("calls")), 2);
        hyprland->write("activewindow>>kitty,~\nconfigrel");
        hyprland->flush();
        QTest::qWait(100);
        QCOMPARE(lines(hypr.filePath("calls")), 2);
        hyprland->write("oaded>>\n");
        QTRY_COMPARE(theme.radius(), 10);
        QCOMPARE(lines(hypr.filePath("calls")), 3);
    }

    void themeReachesHyprlandOnceItListens() {
        QTemporaryDir dir, hypr;
        const QString command = fakeHyprctl(hypr.path());
        QVERIFY(write(hypr.filePath("response.json"), "{\"int\":4}"));
        Theme theme(dir.path(), nullptr, command, hypr.filePath("events.sock"));
        QTRY_COMPARE(theme.radius(), 4);

        QVERIFY(write(hypr.filePath("response.json"), "{\"int\":8}"));
        QLocalServer events;
        QVERIFY(events.listen(hypr.filePath("events.sock")));
        QTRY_VERIFY_WITH_TIMEOUT(events.hasPendingConnections(), 5000);
        QTRY_COMPARE(theme.radius(), 8);
    }

    void translatorFallsBackToEnglish() {
        QTemporaryDir dir;
        Translator translator(dir.path() + "/language", dir.path());
        QCOMPARE(translator.language(), QString("en"));
        QVERIFY(translator.translate("Main", "Save").isNull());
    }

    void translatorFollowsTheLanguageFile() {
        QTemporaryDir dir;
        QVERIFY(write(dir.path() + "/language", "pt-BR\n"));
        QVERIFY(write(dir.path() + "/pt.json", R"({"Save": "Guardar", "Open": "Abrir"})"));
        QVERIFY(write(dir.path() + "/pt-BR.json", R"({"Save": "Salvar"})"));

        Translator translator(dir.path() + "/language", dir.path());
        QCOMPARE(translator.language(), QString("pt-BR"));
        QCOMPARE(translator.translate("Main", "Save"), QString("Salvar"));
        QCOMPARE(translator.translate("Main", "Open"), QString("Abrir"));
        QVERIFY(translator.translate("Main", "Quit").isNull());
    }

    void translatorSeesAFirstPick() {
        QTemporaryDir dir;
        QVERIFY(write(dir.path() + "/da.json", R"({"Save": "Gem"})"));
        Translator translator(dir.path() + "/omarchy/language", dir.path());
        QVERIFY(QDir(dir.path()).mkpath("omarchy"));
        QVERIFY(write(dir.path() + "/omarchy/language", "da\n"));
        QTRY_COMPARE(translator.translate("Main", "Save"), QString("Gem"));
    }

    void translatorPicksPluralForms() {
        QTemporaryDir dir;
        QVERIFY(write(dir.path() + "/language", "ru\n"));
        QVERIFY(write(dir.path() + "/en.json", R"({"%n clips": {"one": "%n clip", "other": "%n clips"},
                                                   "%n files": {"one": "%n file", "other": "%n files"}})"));
        QVERIFY(write(dir.path() + "/ru.json", R"({"%n clips": {"one": "%n клип", "few": "%n клипа", "many": "%n клипов", "other": "%n клипа"}})"));

        Translator translator(dir.path() + "/language", dir.path());
        QCOMPARE(translator.translate("Main", "%n clips", nullptr, 21), QString("%n клип"));
        QCOMPARE(translator.translate("Main", "%n clips", nullptr, 22), QString("%n клипа"));
        QCOMPARE(translator.translate("Main", "%n clips", nullptr, 25), QString("%n клипов"));
        QCOMPARE(translator.translate("Main", "%n files", nullptr, 21), QString("%n files"));
    }

    void englishCatalogListsEveryString() {
        const QString sources = QFileInfo(QFINDTESTDATA("../src/Main.qml")).absolutePath();
        QStringList problems;
        const QMap<QString, bool> used = translatables(sources, &problems);
        const QJsonObject english = readCatalog(sources + "/i18n/en.json");
        for (auto it = used.begin(); it != used.end(); ++it) {
            const QJsonValue value = english.value(it.key());
            if (value.isUndefined())
                problems << "missing from en.json: " + it.key();
            else if (it.value() && (value.toObject().keys() != QStringList{"one", "other"}
                                    || value.toObject().value("other").toString() != it.key()))
                problems << "counted, so needs its one and other forms: " + it.key();
            else if (!it.value() && value.toString() != it.key())
                problems << "should be itself: " + it.key();
        }
        for (const QString &key : english.keys())
            if (!used.contains(key))
                problems << "in en.json but no source translates it: " + key;
        QVERIFY2(problems.isEmpty(), qPrintable(problems.join('\n')));
    }

    void catalogsMatchTheEnglishOne() {
        const QString folder = QFileInfo(QFINDTESTDATA("../src/i18n/en.json")).absolutePath();
        const QJsonObject english = readCatalog(folder + "/en.json");
        QStringList problems;
        for (const QFileInfo &file : QDir(folder).entryInfoList({"*.json"}, QDir::Files)) {
            const QString code = file.completeBaseName();
            const QJsonObject catalog = readCatalog(file.filePath());
            if (catalog.isEmpty())
                problems << code + ": not a JSON object, or empty";
            QSet<QString> categories{"other", Translator::pluralCategory(code, 1000000)};
            for (long long n = 0; n <= 1000; ++n)
                categories << Translator::pluralCategory(code, n);
            for (auto it = catalog.begin(); it != catalog.end(); ++it) {
                const QString where = code + ": " + it.key() + ": ";
                const QJsonValue source = english.value(it.key());
                if (source.isUndefined()) {
                    problems << where + "not in en.json";
                } else if (source.isString()) {
                    if (!it.value().isString() || it.value().toString().isEmpty())
                        problems << where + "needs a translation";
                    else if (placeholders(it.value().toString()) != placeholders(it.key()))
                        problems << where + "has other placeholders than the English";
                } else {
                    const QJsonObject forms = it.value().toObject();
                    const QStringList wanted = placeholders(source.toObject().value("other").toString());
                    for (const QString &category : categories)
                        if (forms.value(category).toString().isEmpty())
                            problems << where + "needs its " + category + " form";
                    for (auto form = forms.begin(); form != forms.end(); ++form) {
                        const QStringList has = placeholders(form.value().toString());
                        QStringList needed = wanted;
                        if (form.key() != "other")
                            needed.removeIf([&](const QString &p) { return p.endsWith('n') && !has.contains(p); });
                        if (has != needed)
                            problems << where + form.key() + " has other placeholders than the English";
                    }
                }
            }
        }
        QVERIFY2(problems.isEmpty(), qPrintable(problems.join('\n')));
    }

    void windowLoadsAnswersKeyboardAndRendersLiveBoard() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("omatask.sock");
        FakeService service(sock);

        Translator translator(dir.path() + "/language");
        QCoreApplication::installTranslator(&translator);
        Theme theme(dir.path());
        Backend backend;
        backend.start(sock);
        QTRY_VERIFY(backend.loaded());

        QQmlApplicationEngine engine;
        QStringList warnings;
        connect(&engine, &QQmlEngine::warnings, this, [&](const QList<QQmlError> &errors) {
            for (const auto &error : errors)
                warnings << error.toString();
        });
        engine.rootContext()->setContextProperty("translator", &translator);
        engine.rootContext()->setContextProperty("theme", &theme);
        engine.rootContext()->setContextProperty("backend", &backend);
        engine.load(QUrl("qrc:/Main.qml"));
        QVERIFY(!engine.rootObjects().isEmpty());
        auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window);
        QVERIFY(QTest::qWaitForWindowExposed(window));
        window->requestActivate();
        QVERIFY(QTest::qWaitForWindowActive(window));

        auto *openCount = item(window->contentItem(), "openCountLabel");
        QVERIFY(openCount);
        QCOMPARE(openCount->property("text").toString(), QString("1 open"));

        // Switch views with keyboard shortcuts B -> L -> A -> T.
        QTest::keyClick(window, 'B');
        QTRY_COMPARE(window->property("viewMode").toInt(), 1);
        QTest::keyClick(window, 'L');
        QTRY_COMPARE(window->property("viewMode").toInt(), 2);
        QTest::keyClick(window, 'A');
        QTRY_COMPARE(window->property("viewMode").toInt(), 3);
        QTest::keyClick(window, 'T');
        QTRY_COMPARE(window->property("viewMode").toInt(), 0);

        // Open Quick Add dialog with N, type title, press Return to create.
        auto *quickAdd = window->findChild<QObject *>("quickAddDialog");
        QVERIFY(quickAdd);
        QTest::keyClick(window, 'N');
        QTRY_VERIFY(quickAdd->property("opened").toBool());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!quickAdd->property("visible").toBool());

        // Open shortcuts popup with ? and dismiss with Escape.
        auto *help = window->findChild<QObject *>("help");
        QVERIFY(help);
        QTest::keyClick(window, '?');
        QTRY_VERIFY(help->property("opened").toBool());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!help->property("visible").toBool());

        // Single-instance command opens task detail drawer.
        backend.handleCommand("task:T-1");
        QTRY_COMPARE(window->property("openTaskId").toString(), QString("T-1"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_COMPARE(window->property("openTaskId").toString(), QString(""));

        // Drag-and-drop moves T-1 from column 0 ("todo") into column 1 ("in-progress").
        QTest::keyClick(window, 'B');
        QTRY_COMPARE(window->property("viewMode").toInt(), 1);
        const QVariant taskVar = backend.taskById("T-1");
        // Drop near the center of the second column (x ~ 470, y ~ 180 in 1240x800 window).
        QMetaObject::invokeMethod(window, "startDrag",
                                  Q_ARG(QVariant, taskVar), Q_ARG(QVariant, QVariant()),
                                  Q_ARG(QVariant, 150.0), Q_ARG(QVariant, 180.0),
                                  Q_ARG(QVariant, 40.0), Q_ARG(QVariant, 20.0));
        // The board view was made just now, and has no size until the next frame.
        const auto dropColumn = [window] {
            QMetaObject::invokeMethod(window, "moveDrag", Q_ARG(QVariant, 470.0), Q_ARG(QVariant, 180.0));
            return window->property("dropColumnId").toString();
        };
        QTRY_COMPARE(dropColumn(), QString("in-progress"));
        QMetaObject::invokeMethod(window, "finishDrag", Q_ARG(QVariant, 470.0), Q_ARG(QVariant, 180.0));
        QTRY_COMPARE(backend.revision(), 2);
        QCOMPARE(backend.taskById("T-1").value("columnId").toString(), QString("in-progress"));
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("task.move"));

        backend.stop();
        QVERIFY2(warnings.isEmpty(), qPrintable(warnings.join('\n')));
        QCoreApplication::removeTranslator(&translator);
    }

    void taskCardOpensItsMenuOnDemand() {
        Connected app;
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        auto *card = item(w.window->contentItem(), "taskCard_T-1");
        QVERIFY(card);
        QVERIFY(!card->property("menuOpen").toBool());
        QVERIFY(QMetaObject::invokeMethod(card, "openMenu"));
        QTRY_VERIFY(card->property("menuOpen").toBool());
        auto *loader = card->findChild<QObject *>("taskCardMenuLoader");
        QVERIFY(loader);
        auto *menu = loader->property("item").value<QObject *>();
        QVERIFY(menu);
        auto *move = menu->findChild<QQuickItem *>("moveTaskToTop");
        QVERIFY(move);
        move->forceActiveFocus();
        QTest::keyClick(w.window, Qt::Key_Space);
        QTRY_COMPARE(app.service.receivedOps.size(), 1);
        const auto op = app.service.receivedOps.last();
        QCOMPARE(op.value("type").toString(), QString("task.move"));
        QCOMPARE(op.value("taskId").toString(), QString("T-1"));
        QCOMPARE(op.value("placement").toString(), QString("top"));
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void columnsChangedOnlyWhenAColumnDoes() {
        Backend backend;
        QSignalSpy columns(&backend, &Backend::columnsChanged);
        QSignalSpy board(&backend, &Backend::boardChanged);

        QJsonObject data = sampleBoard(1);
        backend.loadBoardObject(data);
        QCOMPARE(columns.count(), 1);
        QCOMPARE(board.count(), 1);

        QJsonArray tasks = data.value("tasks").toArray();
        QJsonObject task = tasks.at(0).toObject();
        task.insert("title", "Changed title");
        tasks[0] = task;
        data.insert("tasks", tasks);
        backend.loadBoardObject(data);
        QCOMPARE(board.count(), 2);
        QCOMPARE(columns.count(), 1);

        QJsonArray cols = data.value("columns").toArray();
        QJsonObject col = cols.at(0).toObject();
        col.insert("name", "Renamed column");
        cols[0] = col;
        data.insert("columns", cols);
        backend.loadBoardObject(data);
        QCOMPARE(board.count(), 3);
        QCOMPARE(columns.count(), 2);
    }

    // The blocker candidates are built while the menu is open. They must be there as soon as it
    // is popped up, before any transition ends.
    void blockerMenuListsCandidatesWhenItOpens() {
        Connected app;
        app.service.copy("tasks", "T-1", "T-2", {{"title", "Other"}, {"columnId", "in-progress"}});
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());

        w.window->setProperty("openTaskId", "T-1");
        QObject *menu = nullptr;
        QTRY_VERIFY((menu = w.find("blockerMenu")) != nullptr);
        QCOMPARE(menu->property("count").toInt(), 0);

        QMetaObject::invokeMethod(menu, "popup");
        QCOMPARE(menu->property("count").toInt(), 1); // T-2 is the only candidate
        QTRY_VERIFY(menu->property("opened").toBool());
        QCOMPARE(menu->property("count").toInt(), 1);
        auto *blocker = qobject_cast<QQuickItem *>(w.find("blockerOption_T-2"));
        QVERIFY(blocker);
        blocker->forceActiveFocus();
        QTest::keyClick(w.window, Qt::Key_Space);
        QTRY_COMPARE(app.service.receivedOps.size(), 1);
        const auto op = app.service.receivedOps.last();
        QCOMPARE(op.value("type").toString(), QString("task.update"));
        QCOMPARE(op.value("taskId").toString(), QString("T-1"));
        QCOMPARE(op.value("addBlockers").toArray(), QJsonArray{"T-2"});
    }

    void noteTextSurvivesAFailedSaveAndAnotherNote() {
        Connected app;
        app.service.copy("notes", "N-1", "N-2", {{"title", "Other"}, {"body", "Second"}});
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        QObject *notes = w.find("notesDialog");
        QVERIFY(notes);
        const auto show = [&](const QString &id) {
            notes->setProperty("selectedNoteId", id);
            QMetaObject::invokeMethod(notes, "syncEditors", Q_ARG(QVariant, true));
            return notes->property("loadedNoteId").toString();
        };
        QVERIFY(QMetaObject::invokeMethod(notes, "open"));
        QTRY_VERIFY(w.isOpen("notesDialog"));
        QCOMPARE(show("N-1"), QString("N-1"));

        // The board that follows a failed save has the old text, and must not bring it back.
        app.service.refuseNextCode = "internal";
        app.service.refuseNextMessage = "The disk is full";
        QVERIFY(w.type("noteBody", "Typed"));
        QMetaObject::invokeMethod(notes, "flushNoteSave");
        QTRY_COMPARE(notes->property("saveError").toString(), QString("The disk is full"));
        app.service.board.insert("revision", 2);
        app.service.pushBoard();
        QTRY_COMPARE(app.backend.revision(), 2);
        QCOMPARE(w.text("noteBody"), QString("Typed"));

        // Another note tries the save again. When that fails too, the text waits with its own note.
        app.service.refuseNextMessage = "The disk is full";
        QCOMPARE(show("N-2"), QString("N-2"));
        QCOMPARE(w.text("noteBody"), QString("Second"));
        QTRY_COMPARE(app.service.receivedOps.size(), 2);
        QCOMPARE(app.service.receivedOps.last().value("noteId").toString(), QString("N-1"));
        QTRY_COMPARE(app.drafted("note", "N-1", "body", "saving"), QString("false"));
        QCOMPARE(show("N-1"), QString("N-1"));
        QCOMPARE(w.text("noteBody"), QString("Typed"));

        QMetaObject::invokeMethod(notes, "flushNoteSave");
        QTRY_COMPARE(app.backend.unsavedCount(), 0);
        QCOMPARE(app.saved("notes", "N-1", "body"), QString("Typed"));
        QCOMPARE(app.saved("notes", "N-2", "body"), QString("Second"));
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void quickAddKeepsItsTextUntilTheTaskIsSaved() {
        Connected app;
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        QMetaObject::invokeMethod(w.window, "openQuickAdd");
        QTRY_VERIFY(w.isOpen("quickAddDialog"));
        QVERIFY(w.type("quickAddTitle", "A new task"));
        QVERIFY(w.type("quickAddDescription", "With details"));

        QMetaObject::invokeMethod(w.find("quickAddDialog"), "close");
        QTRY_VERIFY(!w.find("quickAddDialog")->property("visible").toBool());
        QMetaObject::invokeMethod(w.window, "openQuickAdd");
        QTRY_VERIFY(w.isOpen("quickAddDialog"));
        QCOMPARE(w.text("quickAddTitle"), QString("A new task"));
        QCOMPARE(w.text("quickAddDescription"), QString("With details"));

        app.service.refuseNextMessage = "The board is full";
        QVERIFY(w.click("quickAddCreate"));
        QTRY_COMPARE(w.find("quickAddDialog")->property("saveError").toString(), QString("The board is full"));
        QVERIFY(w.isOpen("quickAddDialog"));

        // It is still there after the dialog was closed, too.
        QMetaObject::invokeMethod(w.find("quickAddDialog"), "close");
        QTRY_VERIFY(!w.find("quickAddDialog")->property("visible").toBool());
        QMetaObject::invokeMethod(w.window, "openQuickAdd");
        QTRY_VERIFY(w.isOpen("quickAddDialog"));
        QCOMPARE(w.text("quickAddTitle"), QString("A new task"));
        QCOMPARE(w.text("quickAddDescription"), QString("With details"));

        QVERIFY(w.click("quickAddCreate"));
        QTRY_VERIFY(!w.find("quickAddDialog")->property("visible").toBool());
        QTRY_COMPARE(app.backend.openCount(), 2);
        QCOMPARE(w.text("quickAddTitle"), QString());
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void draftsStayWithTheirTask() {
        Connected app;
        app.service.copy("tasks", "T-1", "T-2", {{"title", "Another task"}});
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        app.backend.handleCommand("task:T-1");
        QTRY_VERIFY(w.find("commentInput"));
        QVERIFY(w.type("commentInput", "For the first"));

        // A refused description stays in its editor.
        app.service.refuseNextMessage = "The description is too long";
        QVERIFY(w.type("taskDescriptionEditor", "Long text"));
        QVERIFY(w.click("taskDescriptionSave"));
        QTRY_VERIFY(!app.drafted("task", "T-1", "description", "error").isEmpty());
        QCOMPARE(w.text("taskDescriptionEditor"), QString("Long text"));
        QVERIFY(!w.isOpen("conflictDialog"));

        app.backend.handleCommand("task:T-2");
        QTRY_COMPARE(w.text("commentInput"), QString());
        QCOMPARE(w.text("taskDescriptionEditor"), app.saved("tasks", "T-2", "description"));
        app.backend.handleCommand("task:T-1");
        QTRY_COMPARE(w.text("commentInput"), QString("For the first"));
        QCOMPARE(w.text("taskDescriptionEditor"), QString("Long text"));
        QCOMPARE(app.service.receivedOps.size(), 1);
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void conflictDialogFollowsTheConflict() {
        Connected app;
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        app.backend.saveDraft("task", "T-1", "title", "Mine", "An older title");
        QTRY_VERIFY(w.isOpen("conflictDialog"));
        QVERIFY(w.click("conflictKeepMine"));
        QTRY_VERIFY(!w.find("conflictDialog")->property("visible").toBool());
        QTRY_COMPARE(app.saved("tasks", "T-1", "title"), QString("Mine"));
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void closingTheWindowAsksAboutUnsavedText() {
        Connected app;
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        app.backend.stashDraft("task", "T-1", "comment", "Not sent", "");
        w.window->close();
        QTRY_VERIFY(w.isOpen("unsavedDialog"));
        QVERIFY(w.window->isVisible());
        QCOMPARE(app.drafted("task", "T-1", "comment"), QString("Not sent"));
        app.backend.discardDraft("task", "T-1", "comment");
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void boardTextIsPlainInControls() {
        const QString name = "<b>R&D</b>";
        Connected app;
        app.service.edit("projects", "proj-1", {{"name", name}});
        app.service.edit("tasks", "T-1", {{"project", QJsonObject{{"id", "proj-1"}, {"name", name}}}});
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        w.window->setProperty("filterProjectId", "proj-1");
        app.backend.handleCommand("task:T-1");
        QTRY_VERIFY(w.find("commentInput"));

        // Every label in the window that shows the name, whatever control it is in.
        int labels = 0;
        std::function<void(QQuickItem *)> check = [&](QQuickItem *from) {
            const QVariant format = from->property("textFormat");
            if (format.isValid() && from->property("text").toString().contains("<b>R")) {
                ++labels;
                QCOMPARE(format.toInt(), int(Qt::PlainText));
                QVERIFY(from->property("text").toString().contains(name));
            }
            for (QQuickItem *child : from->childItems())
                check(child);
        };
        check(w.window->contentItem());
        QVERIFY(labels >= 2);

        for (const QByteArray type : {"SafeMenuItem", "SafeButton"}) {
            QQmlComponent component(&w.engine);
            component.setData("import QtQuick\n" + type + " { text: \"<b>R&D</b>\" }", QUrl("qrc:/Sample.qml"));
            const std::unique_ptr<QObject> control(component.create());
            QVERIFY2(control, qPrintable(component.errorString()));
            auto *label = control->property("contentItem").value<QQuickItem *>();
            QVERIFY(label);
            QCOMPARE(label->property("textFormat").toInt(), int(Qt::PlainText));
            QCOMPARE(label->property("text").toString(), name);
        }
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void archiveDeletesOnlyAfterASecondClick() {
        Connected app;
        app.service.edit("tasks", "T-1", {{"archivedAt", "2026-12-27T13:00:00Z"}});
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        w.window->setProperty("viewMode", 3);
        QTRY_VERIFY(item(w.window->contentItem(), "archiveDelete"));
        auto *remove = item(w.window->contentItem(), "archiveDelete");
        auto *confirmDelete = item(w.window->contentItem(), "archiveDeleteForever");
        QVERIFY(confirmDelete);
        QVERIFY(!confirmDelete->isVisible());
        QMetaObject::invokeMethod(remove, "clicked");
        QVERIFY(confirmDelete->isVisible());
        QVERIFY(!remove->isVisible());
        QTest::qWait(50);
        QVERIFY(app.service.receivedOps.isEmpty());
        QMetaObject::invokeMethod(confirmDelete, "clicked");
        QTRY_COMPARE(app.service.receivedOps.size(), 1);
        QCOMPARE(app.service.receivedOps.last().value("type").toString(), QString("task.delete"));
        QTRY_VERIFY(app.backend.taskById("T-1").isEmpty());
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }

    void priorityEditorRowsFitWithoutClipping() {
        Connected app;
        QVERIFY(app.start());
        Window w(app);
        QVERIFY(w.isShown());
        QObject *dialog = w.find("priorityEditor");
        QVERIFY(dialog);
        QVERIFY(QMetaObject::invokeMethod(dialog, "open"));
        QTRY_VERIFY(w.isOpen("priorityEditor"));

        auto collectRows = [&] {
            QList<QQuickItem *> rows;
            std::function<void(QQuickItem *)> walk = [&](QQuickItem *root) {
                if (!root)
                    return;
                if (root->objectName() == "priorityRow" && root->isVisible())
                    rows << root;
                for (QQuickItem *child : root->childItems())
                    walk(child);
            };
            walk(w.window->contentItem());
            return rows;
        };

        auto isRowLaidOut = [](QQuickItem *card) {
            if (!card || card->width() <= 0 || card->height() <= 0)
                return false;
            QQuickItem *field = item(card, "priorityNameField");
            return field && field->isVisible() && field->width() > 0 && field->height() > 0;
        };

        auto allRowsLaidOut = [&](const QList<QQuickItem *> &rows) {
            for (QQuickItem *card : rows) {
                if (!isRowLaidOut(card))
                    return false;
            }
            return true;
        };

        auto checkInCard = [](QQuickItem *card, QQuickItem *child, const char *label, QRectF *outRect = nullptr) {
            const QRectF rect = child->mapRectToItem(card, QRectF(0, 0, child->width(), child->height()));
            if (outRect)
                *outRect = rect;
            QVERIFY2(rect.width() > 0 && rect.height() > 0,
                     qPrintable(QString("%1 has non-positive size %2x%3").arg(label).arg(rect.width()).arg(rect.height())));
            QVERIFY2(rect.top() >= -0.5 && rect.bottom() <= card->height() + 0.5,
                     qPrintable(QString("%1 vertical [%2, %3] overflows card height %4")
                                    .arg(label)
                                    .arg(rect.top())
                                    .arg(rect.bottom())
                                    .arg(card->height())));
            QVERIFY2(rect.left() >= -0.5 && rect.right() <= card->width() + 0.5,
                     qPrintable(QString("%1 horizontal [%2, %3] overflows card width %4")
                                    .arg(label)
                                    .arg(rect.left())
                                    .arg(rect.right())
                                    .arg(card->width())));
        };

        auto verifyRowFits = [&](QQuickItem *card, bool confirming) {
            QQuickItem *field = item(card, "priorityNameField");
            QVERIFY(field && field->isVisible());
            QRectF fieldRect;
            checkInCard(card, field, "priorityNameField", &fieldRect);
            if (QTest::currentTestFailed())
                return;
            QVERIFY2(fieldRect.width() >= 60.0,
                     qPrintable(QString("priorityNameField squeezed to width %1").arg(fieldRect.width())));

            QQuickItem *upBtn = item(card, "priorityMoveUpButton");
            QQuickItem *downBtn = item(card, "priorityMoveDownButton");
            QQuickItem *deleteBtn = item(card, "priorityDeleteButton");
            QQuickItem *confirmBtn = item(card, "priorityConfirmDelete");
            QQuickItem *cancelBtn = item(card, "priorityCancelDelete");
            QVERIFY(upBtn && downBtn && deleteBtn && confirmBtn && cancelBtn);

            if (confirming) {
                QVERIFY(!upBtn->isVisible());
                QVERIFY(!downBtn->isVisible());
                QVERIFY(!deleteBtn->isVisible());
                QVERIFY(confirmBtn->isVisible());
                QVERIFY(cancelBtn->isVisible());
                QRectF confirmRect;
                QRectF cancelRect;
                checkInCard(card, confirmBtn, "priorityConfirmDelete", &confirmRect);
                checkInCard(card, cancelBtn, "priorityCancelDelete", &cancelRect);
                if (QTest::currentTestFailed())
                    return;
                QVERIFY2(fieldRect.right() <= confirmRect.left() + 0.5,
                         qPrintable(QString("field right %1 overlaps confirm left %2")
                                        .arg(fieldRect.right())
                                        .arg(confirmRect.left())));
                QVERIFY2(confirmRect.right() <= cancelRect.left() + 0.5,
                         qPrintable(QString("confirm right %1 overlaps cancel left %2")
                                        .arg(confirmRect.right())
                                        .arg(cancelRect.left())));
            } else {
                QVERIFY(upBtn->isVisible());
                QVERIFY(downBtn->isVisible());
                QVERIFY(deleteBtn->isVisible());
                QVERIFY(!confirmBtn->isVisible());
                QVERIFY(!cancelBtn->isVisible());
                const int rowIndex = card->property("index").toInt();
                const int rowCount = app.backend.priorities().size();
                QCOMPARE(upBtn->property("enabled").toBool(), rowIndex > 0);
                QCOMPARE(downBtn->property("enabled").toBool(), rowIndex < rowCount - 1);
                QRectF upRect;
                QRectF downRect;
                QRectF deleteRect;
                checkInCard(card, upBtn, "priorityMoveUpButton", &upRect);
                checkInCard(card, downBtn, "priorityMoveDownButton", &downRect);
                checkInCard(card, deleteBtn, "priorityDeleteButton", &deleteRect);
                if (QTest::currentTestFailed())
                    return;
                QVERIFY2(fieldRect.right() <= upRect.left() + 0.5,
                         qPrintable(QString("field right %1 overlaps move-up left %2")
                                        .arg(fieldRect.right())
                                        .arg(upRect.left())));
                QVERIFY2(upRect.right() <= downRect.left() + 0.5,
                         qPrintable(QString("move-up right %1 overlaps move-down left %2")
                                        .arg(upRect.right())
                                        .arg(downRect.left())));
                QVERIFY2(downRect.right() <= deleteRect.left() + 0.5,
                         qPrintable(QString("move-down right %1 overlaps delete left %2")
                                        .arg(downRect.right())
                                        .arg(deleteRect.left())));
            }
        };

        const qreal rowHeight = dialog->property("rowHeight").toReal();
        const qreal rowSpacing = dialog->property("rowSpacing").toReal();
        const qreal maxListHeight = dialog->property("maxListHeight").toReal();
        QVERIFY(rowHeight > 0.0 && rowSpacing >= 0.0 && maxListHeight > rowHeight);

        // 1. Default non-scrolling state: wait for delegates and layout to settle.
        QTRY_VERIFY([&] {
            const auto rows = collectRows();
            return rows.size() == app.backend.priorities().size() && allRowsLaidOut(rows);
        }());

        QQuickItem *list = item(w.window->contentItem(), "priorityList");
        QQuickItem *scrollBar = item(w.window->contentItem(), "priorityListScrollBar");
        QVERIFY(list && scrollBar);
        QTRY_VERIFY(list->height() > 0 && list->height() < maxListHeight);
        QVERIFY(list->property("contentHeight").toReal() <= list->height() + 0.5);

        const auto initialRows = collectRows();
        QCOMPARE(initialRows.size(), app.backend.priorities().size());
        for (QQuickItem *card : initialRows) {
            verifyRowFits(card, false);
            if (QTest::currentTestFailed())
                return;
        }

        // 2. Confirming state: Confirm delete + Cancel replace tool buttons without squeezing or clipping.
        QQuickItem *firstRow = initialRows.first();
        QQuickItem *deleteBtn = item(firstRow, "priorityDeleteButton");
        QVERIFY(deleteBtn);
        QVERIFY(QMetaObject::invokeMethod(deleteBtn, "clicked"));
        QTRY_VERIFY([&] {
            QQuickItem *confirmBtn = item(firstRow, "priorityConfirmDelete");
            QQuickItem *cancelBtn = item(firstRow, "priorityCancelDelete");
            QQuickItem *field = item(firstRow, "priorityNameField");
            return confirmBtn && confirmBtn->isVisible() && confirmBtn->width() > 0 && confirmBtn->x() > 0
                && cancelBtn && cancelBtn->isVisible() && cancelBtn->width() > 0 && cancelBtn->x() > 0
                && field && field->width() > 0;
        }());
        verifyRowFits(firstRow, true);
        if (QTest::currentTestFailed())
            return;

        QQuickItem *cancelBtn = item(firstRow, "priorityCancelDelete");
        QVERIFY(cancelBtn);
        QVERIFY(QMetaObject::invokeMethod(cancelBtn, "clicked"));
        QTRY_VERIFY(!cancelBtn->isVisible());

        // 3. Overflow state: ListView caps at maxListHeight and engages vertical ScrollBar.
        const int minVisibleRows = std::max(1, int((maxListHeight + rowSpacing) / (rowHeight + rowSpacing)));
        const int overflowCount = minVisibleRows + 2;
        QJsonArray manyPriorities;
        for (int i = 0; i < overflowCount; ++i) {
            manyPriorities.append(QJsonObject{
                {"id", QString("prio-%1").arg(i + 1)},
                {"formerIds", QJsonArray{}},
                {"name", QString("Priority %1").arg(i + 1)},
                {"tone", "accent"},
            });
        }
        app.service.board.insert("revision", app.service.board.value("revision").toInt() + 1);
        app.service.board.insert("priorities", manyPriorities);
        app.service.pushBoard();

        QTRY_COMPARE(app.backend.priorities().size(), overflowCount);
        QTRY_VERIFY(list->height() >= maxListHeight - 0.5 && list->height() <= maxListHeight + 0.5);
        QTRY_VERIFY(list->property("contentHeight").toReal() > list->height() + 0.5);
        QTRY_VERIFY(scrollBar->property("size").toReal() > 0.0 && scrollBar->property("size").toReal() < 1.0);
        QTRY_VERIFY(scrollBar->isVisible());
        QTRY_VERIFY([&] {
            const auto rows = collectRows();
            return rows.size() >= minVisibleRows && allRowsLaidOut(rows);
        }());
        for (QQuickItem *card : collectRows()) {
            verifyRowFits(card, false);
            if (QTest::currentTestFailed())
                return;
        }

        // 4. Disconnected state: new-priority tone picker is disabled just like existing rows.
        QQuickItem *newDotMouse = item(w.window->contentItem(), "newPriorityDotMouse");
        QVERIFY(newDotMouse);
        QVERIFY(newDotMouse->property("enabled").toBool());
        QVERIFY(app.goOffline());
        QVERIFY(!newDotMouse->property("enabled").toBool());

        QVERIFY(QMetaObject::invokeMethod(dialog, "close"));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        QVERIFY2(w.warnings.isEmpty(), qPrintable(w.warnings.join('\n')));
    }
};

QTEST_MAIN(OmaTaskTests)
#include "omatask-app_tests.moc"
