#include "client.h"

#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonValue>
#include <unistd.h>

namespace {
constexpr int kInitialReconnectMs = 500;
constexpr int kMaxReconnectMs = 5000;
constexpr qsizetype kMaxLineBytes = 25 * 1024 * 1024;
} // namespace

ServiceClient::ServiceClient(QObject *parent)
    : QObject(parent), m_socketPath(defaultSocketPath()) {
    m_reconnectTimer.setSingleShot(true);
    m_reconnectTimer.setInterval(kInitialReconnectMs);
    connect(&m_reconnectTimer, &QTimer::timeout, this, &ServiceClient::connectSocket);

    connect(&m_socket, &QLocalSocket::connected, this, &ServiceClient::onConnected);
    connect(&m_socket, &QLocalSocket::disconnected, this, &ServiceClient::onDisconnected);
    connect(&m_socket, &QLocalSocket::errorOccurred, this, &ServiceClient::onSocketError);
    connect(&m_socket, &QLocalSocket::readyRead, this, &ServiceClient::onReadyRead);
}

ServiceClient::~ServiceClient() {
    m_destroying = true;
    m_reconnectTimer.stop();
    m_socket.disconnect(this);
    m_socket.abort();
}

QString ServiceClient::defaultSocketPath() {
    if (const QString overridePath = qEnvironmentVariable("TASKVIEW_SOCKET").trimmed(); !overridePath.isEmpty())
        return overridePath;
    const QString runtimeDir = qEnvironmentVariable("XDG_RUNTIME_DIR").trimmed();
    if (!runtimeDir.isEmpty())
        return runtimeDir + "/taskview/taskview.sock";
    return QString("/tmp/taskview-%1/taskview.sock").arg(static_cast<qulonglong>(::getuid()));
}

void ServiceClient::setSocketPath(const QString &path) {
    const QString resolved = path.trimmed().isEmpty() ? defaultSocketPath() : path.trimmed();
    if (resolved == m_socketPath)
        return;
    m_socketPath = resolved;
    if (m_started)
        reconnectNow();
}

void ServiceClient::start() {
    m_started = true;
    m_reconnectTimer.setInterval(kInitialReconnectMs);
    connectSocket();
}

void ServiceClient::stop() {
    m_started = false;
    m_reconnectTimer.stop();
    m_buffer.clear();
    m_socket.abort();
    handleDisconnect("disconnected", tr("Disconnected from service"), false);
    if (m_connected) {
        m_connected = false;
        emit connectionChanged(false, m_lastError);
    }
}

void ServiceClient::reconnectNow() {
    if (!m_started)
        m_started = true;
    m_reconnectTimer.stop();
    m_reconnectTimer.setInterval(kInitialReconnectMs);
    m_buffer.clear();
    m_socket.abort();
    connectSocket();
}

void ServiceClient::connectSocket() {
    if (!m_started || m_destroying)
        return;
    if (m_socket.state() == QLocalSocket::ConnectedState || m_socket.state() == QLocalSocket::ConnectingState)
        return;
    m_buffer.clear();
    m_socket.connectToServer(m_socketPath, QIODevice::ReadWrite);
}

void ServiceClient::scheduleReconnect() {
    if (!m_started || m_destroying)
        return;
    if (!m_reconnectTimer.isActive()) {
        m_reconnectTimer.start();
        m_reconnectTimer.setInterval(std::min(m_reconnectTimer.interval() * 2, kMaxReconnectMs));
    }
}

void ServiceClient::onConnected() {
    m_reconnectTimer.stop();
    m_reconnectTimer.setInterval(kInitialReconnectMs);
    m_connected = true;
    m_lastError.clear();
    emit connectionChanged(true, {});

    sendRequest("hello", {}, [this](bool ok, const QJsonObject &res, const QString &, const QString &) {
        if (ok)
            emit helloReceived(res);
    });
    sendRequest("subscribe", QJsonObject{{"topics", QJsonArray{"board"}}},
                [this](bool ok, const QJsonObject &, const QString &, const QString &msg) {
                    if (!ok && !msg.isEmpty()) {
                        m_lastError = msg;
                        emit connectionChanged(m_connected, m_lastError);
                    } else if (ok) {
                        flushRetryQueue();
                    }
                });
}

void ServiceClient::onDisconnected() {
    m_buffer.clear();
    const bool wasConnected = m_connected;
    m_connected = false;
    if (m_lastError.isEmpty())
        m_lastError = tr("The Task View service is not running.");
    handleDisconnect("disconnected", tr("Connection to the Task View service closed."), m_started && !m_destroying);
    if (wasConnected || !m_destroying)
        emit connectionChanged(false, m_lastError);
    scheduleReconnect();
}

void ServiceClient::onSocketError(QLocalSocket::LocalSocketError) {
    const QString detail = m_socket.errorString();
    m_connected = false;
    m_lastError = detail.isEmpty() ? tr("The Task View service is not running.") : detail;
    handleDisconnect("disconnected", m_lastError, m_started && !m_destroying);
    emit connectionChanged(false, m_lastError);
    scheduleReconnect();
}

void ServiceClient::writeRequest(int id, const QString &method, const QJsonObject &params) {
    QJsonObject req;
    req.insert("id", id);
    req.insert("method", method);
    req.insert("params", params);
    QByteArray line = QJsonDocument(req).toJson(QJsonDocument::Compact);
    line.append('\n');
    m_socket.write(line);
    m_socket.flush();
}

int ServiceClient::sendRequest(const QString &method, const QJsonObject &params, ReplyCallback callback) {
    if (m_socket.state() != QLocalSocket::ConnectedState) {
        if (callback)
            callback(false, {}, "disconnected", tr("The Task View service is not running."));
        return -1;
    }
    const int id = m_nextId++;
    const bool retryable = (method == "apply") && params.contains("origin") && params.value("origin").isObject();
    if (callback || retryable) {
        m_pending.insert(id, PendingRequest{method, params, std::move(callback), retryable});
    }
    writeRequest(id, method, params);
    return id;
}

void ServiceClient::flushRetryQueue() {
    if (m_socket.state() != QLocalSocket::ConnectedState || m_retryQueue.isEmpty())
        return;
    auto queued = std::move(m_retryQueue);
    m_retryQueue.clear();
    for (PendingRequest &req : queued) {
        const int id = m_nextId++;
        const QString method = req.method;
        const QJsonObject params = req.params;
        m_pending.insert(id, std::move(req));
        writeRequest(id, method, params);
    }
}

void ServiceClient::onReadyRead() {
    m_buffer.append(m_socket.readAll());
    if (m_buffer.size() > kMaxLineBytes) {
        m_lastError = tr("Received an oversized message from the service.");
        m_socket.abort();
        return;
    }
    qsizetype nl = m_buffer.indexOf('\n');
    while (nl >= 0) {
        const QByteArray line = m_buffer.left(nl).trimmed();
        m_buffer.remove(0, nl + 1);
        if (!line.isEmpty())
            handleLine(line);
        nl = m_buffer.indexOf('\n');
    }
}

void ServiceClient::handleLine(const QByteArray &line) {
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(line, &err);
    if (err.error != QJsonParseError::NoError || !doc.isObject())
        return;

    const QJsonObject obj = doc.object();
    if (obj.contains("event")) {
        const QString event = obj.value("event").toString();
        const QJsonObject data = obj.value("data").toObject();
        if (event == "board") {
            emit boardEvent(data.value("board").toObject(), data.value("session").toObject(),
                            data.value("change").toObject());
        } else if (event == "summary") {
            emit summaryEvent(data);
        }
        return;
    }

    if (obj.contains("id")) {
        const int id = obj.value("id").toInt(-1);
        auto it = m_pending.find(id);
        if (it == m_pending.end())
            return;
        PendingRequest req = std::move(it.value());
        m_pending.erase(it);
        if (!req.callback)
            return;
        if (obj.contains("error") && obj.value("error").isObject()) {
            const QJsonObject e = obj.value("error").toObject();
            req.callback(false, {}, e.value("code").toString("internal"), e.value("message").toString());
        } else {
            req.callback(true, obj.value("result").toObject(), {}, {});
        }
    }
}

void ServiceClient::handleDisconnect(const QString &code, const QString &message, bool keepRetries) {
    if (!keepRetries && !m_retryQueue.isEmpty()) {
        auto queued = std::move(m_retryQueue);
        m_retryQueue.clear();
        for (PendingRequest &req : queued) {
            if (req.callback)
                req.callback(false, {}, code, message);
        }
    }
    if (m_pending.isEmpty())
        return;
    auto pending = std::move(m_pending);
    m_pending.clear();
    for (auto it = pending.begin(); it != pending.end(); ++it) {
        PendingRequest req = std::move(it.value());
        if (keepRetries && req.retryOnReconnect) {
            m_retryQueue.append(std::move(req));
        } else if (req.callback) {
            req.callback(false, {}, code, message);
        }
    }
}
