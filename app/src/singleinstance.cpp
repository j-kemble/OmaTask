#include "singleinstance.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QLocalSocket>
#include <QLockFile>
#include <cerrno>
#include <sys/stat.h>
#include <unistd.h>

namespace {
constexpr qint64 kMaxCommandBytes = 4096;
}

SingleInstance::SingleInstance(const QString &socketPath, QObject *parent)
    : QObject(parent),
      m_socketPath(socketPath.isEmpty() ? defaultSocketPath() : QDir::current().absoluteFilePath(socketPath)) {}

QString SingleInstance::defaultSocketPath() {
    if (const QString overridePath = qEnvironmentVariable("OMATASK_APP_SOCKET").trimmed(); !overridePath.isEmpty())
        return QDir::current().absoluteFilePath(overridePath);
    const QString runtimeDir = qEnvironmentVariable("XDG_RUNTIME_DIR");
    if (QDir::isAbsolutePath(runtimeDir))
        return runtimeDir + "/omatask/app.sock";
    return QString("/run/user/%1/omatask/app.sock").arg(static_cast<qulonglong>(::getuid()));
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
    const QString parent = QFileInfo(m_socketPath).absolutePath();
    if (!QDir(parent).exists()) {
        if (!QDir().mkpath(QFileInfo(parent).absolutePath()))
            return false;
        const QByteArray nativeParent = QFile::encodeName(parent);
        if (::mkdir(nativeParent.constData(), S_IRWXU) != 0 && errno != EEXIST)
            return false;
    }

    // One start at a time, from the look at the old socket until there is a new one. Without this,
    // two starts can both find a stale socket, and the later one removes the socket of the earlier.
    QLockFile starting(m_socketPath + ".lock");
    if (!starting.tryLock(2000))
        return false;

    const QByteArray socketPath = QFile::encodeName(m_socketPath);
    struct stat entry {};
    if (::lstat(socketPath.constData(), &entry) == 0) {
        if (!S_ISSOCK(entry.st_mode) || entry.st_uid != ::getuid())
            return false;
        QLocalSocket probe;
        probe.connectToServer(m_socketPath);
        if (probe.waitForConnected(400) || probe.error() != QLocalSocket::ConnectionRefusedError)
            return false;
        struct stat current {};
        if (::lstat(socketPath.constData(), &current) == 0) {
            if (current.st_dev != entry.st_dev || current.st_ino != entry.st_ino || !QFile::remove(m_socketPath))
                return false;
        } else if (errno != ENOENT) {
            return false;
        }
    } else if (errno != ENOENT) {
        return false;
    }

    m_server.setSocketOptions(QLocalServer::UserAccessOption);
    if (!m_server.listen(m_socketPath))
        return false;
    connect(&m_server, &QLocalServer::newConnection, this, [this] {
        while (auto *conn = m_server.nextPendingConnection()) {
            conn->setReadBufferSize(kMaxCommandBytes);
            connect(conn, &QLocalSocket::readyRead, this, [this, conn] {
                while (conn->canReadLine()) {
                    const QByteArray bytes = conn->readLine(kMaxCommandBytes + 1);
                    if (!bytes.endsWith('\n')) {
                        conn->abort();
                        return;
                    }
                    const QString line = QString::fromUtf8(bytes).trimmed();
                    conn->write("ok\n");
                    conn->flush();
                    if (!line.isEmpty())
                        emit commandReceived(line);
                }
                if (conn->bytesAvailable() >= kMaxCommandBytes)
                    conn->abort();
            });
            connect(conn, &QLocalSocket::disconnected, conn, &QObject::deleteLater);
        }
    });
    return true;
}
