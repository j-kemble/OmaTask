#pragma once

#include <QHash>
#include <QJsonObject>
#include <QLocalSocket>
#include <QObject>
#include <QTimer>
#include <QVector>
#include <functional>

// Line-delimited JSON client over the taskview Unix socket (Protocol 1 in API.md).
class ServiceClient : public QObject {
    Q_OBJECT

public:
    using ReplyCallback = std::function<void(bool ok, const QJsonObject &result, const QString &errorCode,
                                             const QString &errorMessage)>;

    explicit ServiceClient(QObject *parent = nullptr);
    ~ServiceClient() override;

    static QString defaultSocketPath();

    QString socketPath() const { return m_socketPath; }
    void setSocketPath(const QString &path);

    bool connected() const { return m_connected; }
    QString lastError() const { return m_lastError; }

    void start();
    void stop();
    void reconnectNow();

    int sendRequest(const QString &method, const QJsonObject &params, ReplyCallback callback = {});

signals:
    void connectionChanged(bool connected, const QString &error);
    void boardEvent(const QJsonObject &board, const QJsonObject &session, const QJsonObject &change);
    void summaryEvent(const QJsonObject &summary);
    void helloReceived(const QJsonObject &info);

private:
    struct PendingRequest {
        QString method;
        QJsonObject params;
        ReplyCallback callback;
        bool retryOnReconnect = false;
    };

    void connectSocket();
    void scheduleReconnect();
    void onConnected();
    void onDisconnected();
    void onSocketError(QLocalSocket::LocalSocketError error);
    void onReadyRead();
    void handleLine(const QByteArray &line);
    void handleDisconnect(const QString &code, const QString &message, bool keepRetries);
    void flushRetryQueue();
    void writeRequest(int id, const QString &method, const QJsonObject &params);

    QString m_socketPath;
    QLocalSocket m_socket;
    QTimer m_reconnectTimer;
    QByteArray m_buffer;
    bool m_started = false;
    bool m_connected = false;
    bool m_destroying = false;
    QString m_lastError;
    int m_nextId = 1;
    QHash<int, PendingRequest> m_pending;
    QVector<PendingRequest> m_retryQueue;
};
