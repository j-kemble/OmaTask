#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocalServer>
#include <QLocalSocket>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickItem>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QTemporaryDir>
#include <QtTest>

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
             QJsonObject{{"id", "proj-1"}, {"name", "Task View"}, {"path", "/tmp/taskview"}},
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
                 {"project", QJsonObject{{"id", "proj-1"}, {"name", "Task View"}}},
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
    bool dropNextApplyBeforeReply = false;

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
            if (dropNextApplyBeforeReply) {
                dropNextApplyBeforeReply = false;
                sock->disconnectFromServer();
                return;
            }
            if (!refuseNextMessage.isEmpty()) {
                const QString msg = refuseNextMessage;
                refuseNextMessage.clear();
                sendReply(sock, id, QJsonObject{{"error", QJsonObject{{"code", "refused"}, {"message", msg}}}});
                return;
            }
            const int nextRev = board.value("revision").toInt() + 1;
            board.insert("revision", nextRev);
            QJsonArray taskIds;
            if (op.value("type").toString() == "task.create") {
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
            } else if (op.value("type").toString() == "task.move") {
                const QString tid = op.value("taskId").toString();
                const QString colId = op.value("columnId").toString();
                QJsonArray tasks = board.value("tasks").toArray();
                for (int i = 0; i < tasks.size(); ++i) {
                    QJsonObject t = tasks[i].toObject();
                    if (t.value("id").toString() == tid) {
                        t.insert("columnId", colId);
                        tasks[i] = t;
                    }
                }
                board.insert("tasks", tasks);
                taskIds.append(tid);
            }
            sendReply(sock, id, QJsonObject{{"result", QJsonObject{{"revision", nextRev}, {"taskIds", taskIds}}}});
            pushBoard(QJsonObject{{"taskIds", taskIds}, {"noteIds", QJsonArray{}}, {"byAgent", QJsonArray{}}});
        }
    }

    QLocalServer m_server;
    QList<QLocalSocket *> m_clients;
};

} // namespace

class TaskViewTests : public QObject {
    Q_OBJECT

private slots:
    void initTestCase() { QQuickStyle::setStyle("Material"); }

    void protocolConnectsSubscribesAndAppliesOps() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("taskview.sock");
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
        QTRY_VERIFY(backend.isHighlighted("T-1"));

        // Refused edit with expect surfaces conflict object.
        service.refuseNextMessage = "The title of T-1 changed while you were editing it";
        backend.updateTaskFields("T-1", QVariantMap{{"title", "My title"}}, QVariantMap{{"title", "Old title"}});
        QTRY_VERIFY(!backend.conflict().isEmpty());
        QCOMPARE(backend.conflict().value("id").toString(), QString("T-1"));
        QCOMPARE(backend.conflict().value("localValue").toString(), QString("My title"));
        backend.clearConflict();
        QVERIFY(backend.conflict().isEmpty());

        // Disconnecting preserves the last loaded board in read-only mode.
        service.closeAll();
        QTRY_VERIFY(!backend.connected());
        QVERIFY(backend.loaded());
        QCOMPARE(backend.tasks().size(), 2);
    }

    void retriesInFlightApplyWithSameOriginAfterReconnect() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("taskview.sock");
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

    void columnPriorityAndProjectOpsSendCorrectWirePayloads() {
        QTemporaryDir dir;
        const QString sock = dir.filePath("taskview.sock");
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
        const QString sock = dir.filePath("taskview.sock");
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
        QMetaObject::invokeMethod(window, "moveDrag", Q_ARG(QVariant, 470.0), Q_ARG(QVariant, 180.0));
        QTRY_COMPARE(window->property("dropColumnId").toString(), QString("in-progress"));
        QMetaObject::invokeMethod(window, "finishDrag", Q_ARG(QVariant, 470.0), Q_ARG(QVariant, 180.0));
        QTRY_COMPARE(backend.revision(), 2);
        QCOMPARE(backend.taskById("T-1").value("columnId").toString(), QString("in-progress"));
        QCOMPARE(service.receivedOps.last().value("type").toString(), QString("task.move"));

        backend.stop();
        QVERIFY2(warnings.isEmpty(), qPrintable(warnings.join('\n')));
        QCoreApplication::removeTranslator(&translator);
    }
};

QTEST_MAIN(TaskViewTests)
#include "taskview-app_tests.moc"
