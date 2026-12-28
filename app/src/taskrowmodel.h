#pragma once

#include <QAbstractListModel>
#include <QList>
#include <QPointer>
#include <QQmlParserStatus>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>

#include "backend.h"

class TaskRowModel : public QAbstractListModel, public QQmlParserStatus {
    Q_OBJECT
    Q_INTERFACES(QQmlParserStatus)

    Q_PROPERTY(Backend *backend READ backend WRITE setBackend NOTIFY backendChanged)
    Q_PROPERTY(QString columnId READ columnId WRITE setColumnId NOTIFY filterChanged)
    Q_PROPERTY(QString searchQuery READ searchQuery WRITE setSearchQuery NOTIFY filterChanged)
    Q_PROPERTY(QString filterProjectId READ filterProjectId WRITE setFilterProjectId NOTIFY filterChanged)
    Q_PROPERTY(QString filterAssignee READ filterAssignee WRITE setFilterAssignee NOTIFY filterChanged)
    Q_PROPERTY(QStringList filterPriorities READ filterPriorities WRITE setFilterPriorities NOTIFY filterChanged)
    Q_PROPERTY(QStringList filterLabels READ filterLabels WRITE setFilterLabels NOTIFY filterChanged)
    Q_PROPERTY(int columnsPerRow READ columnsPerRow WRITE setColumnsPerRow NOTIFY columnsPerRowChanged)
    Q_PROPERTY(bool active READ active WRITE setActive NOTIFY activeChanged)
    Q_PROPERTY(int taskCount READ taskCount NOTIFY taskCountChanged)
    Q_PROPERTY(QVariantList tasks READ tasks NOTIFY tasksChanged)

public:
    enum Roles {
        LeftTaskRole = Qt::UserRole + 1,
        RightTaskRole,
        HasRightTaskRole,
        LeftIndexRole,
        RightIndexRole,
    };
    Q_ENUM(Roles)

    explicit TaskRowModel(QObject *parent = nullptr);

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    void classBegin() override;
    void componentComplete() override;

    Backend *backend() const { return m_backend; }
    void setBackend(Backend *backend);

    QString columnId() const { return m_columnId; }
    void setColumnId(const QString &columnId);

    QString searchQuery() const { return m_searchQuery; }
    void setSearchQuery(const QString &searchQuery);

    QString filterProjectId() const { return m_filterProjectId; }
    void setFilterProjectId(const QString &filterProjectId);

    QString filterAssignee() const { return m_filterAssignee; }
    void setFilterAssignee(const QString &filterAssignee);

    QStringList filterPriorities() const { return m_filterPriorities; }
    void setFilterPriorities(const QStringList &filterPriorities);

    QStringList filterLabels() const { return m_filterLabels; }
    void setFilterLabels(const QStringList &filterLabels);

    int columnsPerRow() const { return m_columnsPerRow; }
    void setColumnsPerRow(int columnsPerRow);

    bool active() const { return m_active; }
    void setActive(bool active);

    int taskCount() const { return static_cast<int>(m_tasks.size()); }
    QVariantList tasks() const { return m_tasks; }

signals:
    void backendChanged();
    void filterChanged();
    void columnsPerRowChanged();
    void activeChanged();
    void taskCountChanged();
    void tasksChanged();

private:
    struct Row {
        QVariantMap left;
        QVariantMap right;
        bool hasRight = false;
        int leftIndex = 0;
        int rightIndex = -1;

        bool operator==(const Row &other) const;
    };

    void onBoardChanged();
    void onBackendDestroyed();
    void sync();

    QPointer<Backend> m_backend;
    QString m_columnId;
    QString m_searchQuery;
    QString m_filterProjectId;
    QString m_filterAssignee;
    QStringList m_filterPriorities;
    QStringList m_filterLabels;
    int m_columnsPerRow = 1;
    bool m_active = true;
    bool m_constructing = false;
    bool m_dirty = false;

    QVariantList m_tasks;
    QList<Row> m_rows;
};
