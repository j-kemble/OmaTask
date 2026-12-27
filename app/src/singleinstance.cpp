#include "singleinstance.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QLocalSocket>
#include <unistd.h>

SingleInstance::SingleInstance(const QString &socketPath, QObject *parent)
    : QObject(parent), m_socketPath(socketPath.isEmpty() ? defaultSocketPath() : socketPath) {}

SingleInstance::~SingleInstance() {
    if (m_server.isListening()) {
        m_server.close();
        QFile::remove(m_socketPath);
    }
}

QString SingleInstance::defaultSocketPath() {
    if (const QString overridePath = qEnvironmentVariable("TASKVIEW_APP_SOCKET").trimmed(); !overridePath.isEmpty())
        return overridePath;
    const QString runtimeDir = qEnvironmentVariable("XDG_RUNTIME_DIR").trimmed();
    if (!runtimeDir.isEmpty())
        return runtimeDir + "/taskview/app.sock";
    return QString("/tmp/taskview-%1/app.sock").arg(static_cast<qulonglong>(::getuid()));
}

bool SingleInstance::tryForward(const QString &command, int timeoutMs) const {
    QLocalSocket probe;
    probe.connectToServer(m_socketPath, QIODevice::ReadWrite);
    if (!probe.waitForConnected(timeoutMs))
        return false;
    probe.write((command + "\n").toUtf8());
    probe.flush();
    probe.waitForBytesWritten(timeoutMs);
    probe.waitForReadyRead(timeoutMs);
    probe.disconnectFromServer();
    return true;
}

bool SingleInstance::listen() {
    const QFileInfo info(m_socketPath);
    QDir().mkpath(info.absolutePath());
    QFile::setPermissions(info.absolutePath(),
                          QFileDevice::ReadOwner | QFileDevice::WriteOwner | QFileDevice::ExeOwner);
    QLocalServer::removeServer(m_socketPath);
    if (!m_server.listen(m_socketPath))
        return false;
    QFile::setPermissions(m_socketPath, QFileDevice::ReadOwner | QFileDevice::WriteOwner);
    connect(&m_server, &QLocalServer::newConnection, this, [this] {
        while (auto *conn = m_server.nextPendingConnection()) {
            connect(conn, &QLocalSocket::readyRead, this, [this, conn] {
                while (conn->canReadLine()) {
                    const QString line = QString::fromUtf8(conn->readLine()).trimmed();
                    conn->write("ok\n");
                    conn->flush();
                    if (!line.isEmpty())
                        emit commandReceived(line);
                }
            });
            connect(conn, &QLocalSocket::disconnected, conn, &QObject::deleteLater);
        }
    });
    return true;
}
