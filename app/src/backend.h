#pragma once

#include <QColor>
#include <QJsonObject>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <optional>
#include <QVariantList>
#include <QVariantMap>

#include "client.h"

class Backend : public QObject {
    Q_OBJECT

    Q_PROPERTY(bool connected READ connected NOTIFY connectionChanged)
    Q_PROPERTY(bool loaded READ loaded NOTIFY boardChanged)
    Q_PROPERTY(QString serviceError READ serviceError NOTIFY connectionChanged)
    Q_PROPERTY(QString socketPath READ socketPath NOTIFY socketPathChanged)
    Q_PROPERTY(QString boardId READ boardId NOTIFY boardChanged)
    Q_PROPERTY(int revision READ revision NOTIFY boardChanged)
    Q_PROPERTY(QString notice READ notice NOTIFY boardChanged)
    Q_PROPERTY(QVariantList columns READ columns NOTIFY boardChanged)
    Q_PROPERTY(QVariantList tasks READ tasks NOTIFY boardChanged)
    Q_PROPERTY(QVariantList priorities READ priorities NOTIFY boardChanged)
    Q_PROPERTY(QVariantList projects READ projects NOTIFY boardChanged)
    Q_PROPERTY(QVariantList notes READ notes NOTIFY boardChanged)
    Q_PROPERTY(int openCount READ openCount NOTIFY boardChanged)
    Q_PROPERTY(int archivedCount READ archivedCount NOTIFY boardChanged)
    Q_PROPERTY(QStringList allLabels READ allLabels NOTIFY boardChanged)
    Q_PROPERTY(QVariantList knownActors READ knownActors NOTIFY boardChanged)
    Q_PROPERTY(QStringList highlightedIds READ highlightedIds NOTIFY highlightedChanged)
    Q_PROPERTY(QString toastMessage READ toastMessage NOTIFY toastChanged)
    Q_PROPERTY(bool toastIsError READ toastIsError NOTIFY toastChanged)
    Q_PROPERTY(QVariantMap conflict READ conflict NOTIFY conflictChanged)
    Q_PROPERTY(QStringList tones READ tones CONSTANT)

public:
    explicit Backend(QObject *parent = nullptr);

    void start(const QString &socketPath = {});
    void stop();

    bool connected() const { return m_connected; }
    bool loaded() const { return m_loaded; }
    QString serviceError() const { return m_serviceError; }
    QString socketPath() const { return m_client.socketPath(); }
    QString boardId() const { return m_boardId; }
    int revision() const { return m_revision; }
    QString notice() const { return m_notice; }
    QVariantList columns() const { return m_columns; }
    QVariantList tasks() const { return m_tasks; }
    QVariantList priorities() const { return m_priorities; }
    QVariantList projects() const { return m_projects; }
    QVariantList notes() const { return m_notes; }
    int openCount() const { return m_openCount; }
    int archivedCount() const { return m_archivedCount; }
    QStringList allLabels() const { return m_allLabels; }
    QVariantList knownActors() const { return m_knownActors; }
    QStringList highlightedIds() const { return m_highlightedIds; }
    QString toastMessage() const { return m_toastMessage; }
    bool toastIsError() const { return m_toastIsError; }
    QVariantMap conflict() const { return m_conflict; }
    QStringList tones() const;

    // Test / offline loader helper.
    void loadBoardObject(const QJsonObject &board, const QJsonObject &session = {},
                         const QJsonObject &change = {});

    // While a card is dragged, new boards wait: showing one rebuilds the cards, the one under the
    // pointer included, and that would end the drag.
    Q_INVOKABLE void holdBoard(bool hold);

    // Read-only query helpers for QML views.
    Q_INVOKABLE QVariantList tasksForColumn(const QString &columnId, const QString &query = {},
                                            const QString &projectId = {}, const QString &assigneeKey = {},
                                            const QStringList &priorityIds = {},
                                            const QStringList &labels = {}) const;
    Q_INVOKABLE QVariantList archivedTasks(const QString &query = {}, const QString &projectId = {},
                                           const QString &assigneeKey = {},
                                           const QStringList &priorityIds = {},
                                           const QStringList &labels = {}) const;
    Q_INVOKABLE QVariantMap taskById(const QString &taskId) const;
    Q_INVOKABLE QVariantMap columnById(const QString &columnId) const;
    Q_INVOKABLE QVariantMap priorityById(const QString &priorityId) const;
    Q_INVOKABLE QVariantMap noteById(const QString &noteId) const;
    Q_INVOKABLE QVariantList openBlockersForTask(const QString &taskId) const;
    Q_INVOKABLE QVariantList blocksForTask(const QString &taskId) const;
    Q_INVOKABLE QVariantList blockerCandidatesForTask(const QString &taskId) const;
    Q_INVOKABLE bool canToggleDone(const QString &taskId) const;
    Q_INVOKABLE bool isHighlighted(const QString &id) const;
    Q_INVOKABLE QColor toneColor(const QString &tone, bool light, const QVariantMap &themeColors) const;
    Q_INVOKABLE QString formatDueDate(const QString &dueDate) const;
    Q_INVOKABLE int dueDateUrgency(const QString &dueDate) const; // 0=normal, 1=today, 2=overdue
    Q_INVOKABLE QString formatAgo(const QString &isoTimestamp) const;
    Q_INVOKABLE QString noteLabel(const QVariantMap &note) const;
    Q_INVOKABLE QVariantList calendarDays(int year, int month) const; // month: 1..12
    Q_INVOKABLE QString monthLabel(int year, int month) const;
    Q_INVOKABLE QString todayDateString() const;
    Q_INVOKABLE QString addDaysToToday(int days) const;
    Q_INVOKABLE void copyToClipboard(const QString &text);

    // Mutations (all map 1:1 to API.md `apply` operations).
    Q_INVOKABLE void createTask(const QString &title, const QString &columnId = {},
                                const QString &description = {}, const QString &priority = {},
                                const QString &projectId = {}, const QString &dueDate = {},
                                const QStringList &labels = {}, const QVariant &placement = "bottom");
    Q_INVOKABLE void updateTaskFields(const QString &taskId, const QVariantMap &fields,
                                      const QVariantMap &expect = {});
    Q_INVOKABLE void updateTaskLabels(const QString &taskId, const QStringList &addLabels,
                                      const QStringList &removeLabels);
    Q_INVOKABLE void updateTaskBlockers(const QString &taskId, const QStringList &addBlockers,
                                        const QStringList &removeBlockers);
    Q_INVOKABLE void moveTask(const QString &taskId, const QString &columnId, const QVariant &placement);
    Q_INVOKABLE void toggleTaskDone(const QString &taskId);
    Q_INVOKABLE void archiveTasks(const QStringList &taskIds);
    Q_INVOKABLE void restoreTasks(const QStringList &taskIds);
    Q_INVOKABLE void deleteTasks(const QStringList &taskIds);

    Q_INVOKABLE void addComment(const QString &taskId, const QString &body);
    Q_INVOKABLE void deleteComment(const QString &taskId, const QString &commentId);

    Q_INVOKABLE void addChecklistItem(const QString &taskId, const QString &text);
    Q_INVOKABLE void updateChecklistItem(const QString &taskId, const QString &itemId,
                                         const QVariant &text, const QVariant &done,
                                         const QString &expectText = {});
    Q_INVOKABLE void removeChecklistItem(const QString &taskId, const QString &itemId);

    Q_INVOKABLE void createColumn(const QString &name, const QString &tone, bool done, int wipLimit);
    Q_INVOKABLE void updateColumn(const QString &columnId, const QString &name, const QString &tone,
                                  bool done, int wipLimit);
    Q_INVOKABLE void moveColumn(const QString &columnId, int index);
    Q_INVOKABLE void deleteColumn(const QString &columnId, const QString &moveTasksTo = {});

    Q_INVOKABLE void createPriority(const QString &name, const QString &tone);
    Q_INVOKABLE void updatePriority(const QString &priorityId, const QString &name, const QString &tone);
    Q_INVOKABLE void movePriority(const QString &priorityId, int index);
    Q_INVOKABLE void deletePriority(const QString &priorityId, const QString &moveTasksTo = "none");

    Q_INVOKABLE void createProject(const QString &name, const QString &path = {});
    Q_INVOKABLE void updateProject(const QString &projectId, const QString &name, const QString &path = {});
    Q_INVOKABLE void deleteProject(const QString &projectId);

    Q_INVOKABLE void createNote(const QString &title = {}, const QString &body = {});
    Q_INVOKABLE void updateNote(const QString &noteId, const QVariant &title, const QVariant &body,
                                const QVariantMap &expect = {});
    Q_INVOKABLE void deleteNote(const QString &noteId);

    Q_INVOKABLE void dismissNotice();
    Q_INVOKABLE void dismissToast();
    Q_INVOKABLE void clearConflict();
    Q_INVOKABLE void resolveConflictKeepMine();
    Q_INVOKABLE void reconnect();

    // Invoked by single-instance IPC / CLI args.
    void handleCommand(const QString &command);

signals:
    void connectionChanged();
    void socketPathChanged();
    void boardChanged();
    void highlightedChanged();
    void toastChanged();
    void conflictChanged();
    void noteCreated(const QString &noteId);
    void taskCreated(const QString &taskId);
    void showWindowRequested();
    void toggleWindowRequested();
    void quickAddRequested();
    void openTaskRequested(const QString &taskId);

private:
    struct HeldBoard {
        QJsonObject board, session, change;
    };
    bool m_holding = false;
    std::optional<HeldBoard> m_held;
    void applyOp(const QJsonObject &op, const QStringList &targetIds = {},
                 std::function<void(bool ok, const QJsonObject &result, const QString &code,
                                    const QString &message)> onDone = {});
    QJsonObject buildOrigin(const QStringList &targetIds) const;
    void showToast(const QString &message, bool isError = false);
    void recomputeDerived();
    bool taskMatchesFilters(const QVariantMap &task, const QString &query, const QString &projectId,
                            const QString &assigneeKey, const QStringList &priorityIds,
                            const QStringList &labels) const;
    QString findColumnId(const QString &idOrFormer) const;
    QString findPriorityId(const QString &idOrFormer) const;
    void applyOptimisticMove(const QString &taskId, const QString &columnId, const QJsonValue &placement);

    ServiceClient m_client;
    bool m_connected = false;
    bool m_loaded = false;
    QString m_serviceError;
    QString m_boardId;
    int m_revision = -1;
    QString m_sessionId;
    int m_sessionLoadedRevision = 0;
    QString m_notice;

    QVariantList m_columns;
    QVariantList m_tasks;
    QVariantList m_serverTasks;
    QVariantList m_priorities;
    QVariantList m_projects;
    QVariantList m_notes;

    int m_openCount = 0;
    int m_archivedCount = 0;
    QStringList m_allLabels;
    QVariantList m_knownActors;

    QStringList m_highlightedIds;
    QTimer m_highlightTimer;

    QString m_toastMessage;
    bool m_toastIsError = false;
    QTimer m_toastTimer;

    QVariantMap m_conflict;
};
