#pragma once

#include <QLocalServer>
#include <QObject>
#include <QString>

// Single-instance IPC server/client over $XDG_RUNTIME_DIR/omatask/app.sock.
class SingleInstance : public QObject {
    Q_OBJECT

public:
    explicit SingleInstance(const QString &socketPath = {}, QObject *parent = nullptr);

    static QString defaultSocketPath();

    // Tries to pass `command` to an already-running instance. Returns true if
    // another instance accepted it (so this process should exit).
    bool tryForward(const QString &command, int timeoutMs = 400) const;

    // Starts listening as the primary instance. False when another instance does so already, also
    // one that started at the same moment: `tryForward` reaches it then.
    bool listen();

signals:
    void commandReceived(const QString &command);

private:
    QString m_socketPath;
    QLocalServer m_server;
};
