#pragma once

#include <QColor>
#include <QJsonObject>
#include <QObject>
#include <QSet>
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
    Q_PROPERTY(int revision READ revision NOTIFY boardChanged)
    Q_PROPERTY(QString notice READ notice NOTIFY boardChanged)
    Q_PROPERTY(QVariantList columns READ columns NOTIFY columnsChanged)
    Q_PROPERTY(QVariantList priorities READ priorities NOTIFY prioritiesChanged)
    Q_PROPERTY(QVariantList projects READ projects NOTIFY boardChanged)
    Q_PROPERTY(QVariantList notes READ notes NOTIFY boardChanged)
    Q_PROPERTY(int openCount READ openCount NOTIFY boardChanged)
    Q_PROPERTY(QStringList allLabels READ allLabels NOTIFY boardChanged)
    Q_PROPERTY(QVariantList knownActors READ knownActors NOTIFY boardChanged)
    Q_PROPERTY(QStringList highlightedIds READ highlightedIds NOTIFY highlightedChanged)
    Q_PROPERTY(QString toastMessage READ toastMessage NOTIFY toastChanged)
    Q_PROPERTY(bool toastIsError READ toastIsError NOTIFY toastChanged)
    // The first edit that cannot be saved because someone else changed or deleted its item:
    // {kind, id, field, localValue, remoteValue, missing, message}. Empty when there is none.
    Q_PROPERTY(QVariantMap conflict READ conflict NOTIFY conflictChanged)
    // Texts that were typed and are not on the board, see `stashDraft`.
    Q_PROPERTY(int unsavedCount READ unsavedCount NOTIFY draftsChanged)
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
    QStringList allLabels() const { return m_allLabels; }
    QVariantList knownActors() const { return m_knownActors; }
    QStringList highlightedIds() const { return m_highlightedIds; }
    QString toastMessage() const { return m_toastMessage; }
    bool toastIsError() const { return m_toastIsError; }
    QVariantMap conflict() const { return m_conflict; }
    int unsavedCount() const { return m_drafts.size(); }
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
    Q_INVOKABLE QVariantMap columnPauseCounts(const QString &columnId) const;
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

    // Drafts: typed text that the board does not have yet. They live here and not in the editors,
    // so that they survive a closed panel, another task or note, and a save that fails.
    //
    // `kind` is "task" or "note". `field` is "title", "description" or "body", or "comment" for a
    // new comment. `base` is the saved text the edit started from; it matters only for a new draft.

    // Remembers what is in an editor without saving it. Text equal to its base is forgotten.
    Q_INVOKABLE void stashDraft(const QString &kind, const QString &id, const QString &field,
                                const QString &text, const QString &base);
    // Saves the text. It stays a draft until the service has it, and is sent again after a
    // reconnect. Edits made while a save is under way follow it.
    Q_INVOKABLE void saveDraft(const QString &kind, const QString &id, const QString &field,
                               const QString &text, const QString &base);
    Q_INVOKABLE void discardDraft(const QString &kind, const QString &id, const QString &field);
    // Tells a task or note apart from another one that has its ID on a replaced board. Editors load
    // their text again when it changes.
    Q_INVOKABLE QString itemKey(const QString &kind, const QString &id) const;
    // {text, base, error, saving}, or empty when there is no draft.
    Q_INVOKABLE QVariantMap draft(const QString &kind, const QString &id, const QString &field) const;
    // Sends the comment drafted for a task. A failed one becomes a draft again, and is not sent
    // again by itself: a comment has no earlier text that would show it was already there.
    Q_INVOKABLE void sendComment(const QString &taskId);

    // Mutations (all map 1:1 to API.md `apply` operations).

    // Returns a token for `taskCreateFinished`, or 0 when there is no title.
    Q_INVOKABLE int createTask(const QString &title, const QString &columnId = {},
                               const QString &description = {}, const QString &priority = {},
                               const QString &projectId = {}, const QString &dueDate = {},
                               const QStringList &labels = {}, const QVariant &placement = "bottom");
    Q_INVOKABLE void updateTaskFields(const QString &taskId, const QVariantMap &fields);
    Q_INVOKABLE void updateTaskLabels(const QString &taskId, const QStringList &addLabels,
                                      const QStringList &removeLabels);
    Q_INVOKABLE void updateTaskBlockers(const QString &taskId, const QStringList &addBlockers,
                                        const QStringList &removeBlockers);
    Q_INVOKABLE void moveTask(const QString &taskId, const QString &columnId, const QVariant &placement);
    Q_INVOKABLE void toggleTaskDone(const QString &taskId);
    Q_INVOKABLE void toggleTaskPaused(const QString &taskId);
    Q_INVOKABLE void setColumnPaused(const QString &columnId, bool paused);
    Q_INVOKABLE void archiveTasks(const QStringList &taskIds);
    Q_INVOKABLE void restoreTasks(const QStringList &taskIds);
    Q_INVOKABLE void deleteTasks(const QStringList &taskIds);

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
    Q_INVOKABLE void deleteNote(const QString &noteId);

    Q_INVOKABLE void dismissNotice();
    Q_INVOKABLE void dismissToast();
    // Drops the draft in conflict, and keeps what is saved.
    Q_INVOKABLE void clearConflict();
    // Saves the draft in conflict over what is saved now.
    Q_INVOKABLE void resolveConflictKeepMine();
    Q_INVOKABLE void reconnect();

    // Invoked by single-instance IPC / CLI args.
    void handleCommand(const QString &command);

signals:
    void connectionChanged();
    void socketPathChanged();
    void boardChanged();
    // Only when the columns themselves differ, so that the column views are not rebuilt by other changes.
    void columnsChanged();
    void prioritiesChanged();
    void highlightedChanged();
    void toastChanged();
    void conflictChanged();
    void noteCreated(const QString &noteId);
    void columnCreated(const QString &columnId);
    // Always after `createTask` has returned its token.
    void taskCreateFinished(int token, bool ok, const QString &message);
    void draftsChanged();
    void draftSaved(const QString &kind, const QString &id, const QString &field, const QString &saved);
    void draftFailed(const QString &kind, const QString &id, const QString &field);
    // The user kept the saved version in a conflict.
    void draftDiscarded(const QString &kind, const QString &id, const QString &field);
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
    bool taskMatchesFilters(const QVariantMap &task, const QString &needle, const QString &projectId,
                            const QString &assigneeKey, const QStringList &priorityIds,
                            const QStringList &labels) const;
    QString findColumnId(const QString &idOrFormer) const;
    QString findPriorityId(const QString &idOrFormer) const;
    void applyOptimisticMove(const QString &taskId, const QString &columnId, const QJsonValue &placement);
    void applyDelete(const QJsonObject &op, const QStringList &ids);

    struct Draft {
        int number = 0;
        QString kind, id, field;
        // With the ID, these name the task or note. Another board, or one restored from a copy, can
        // use the same ID for something else, which must never get this text.
        QString boardId, createdAt;
        QString text; // in the editor
        QString base; // the saved text that the edit started from
        std::optional<QString> wanted; // the user asked to save this
        QString sent;
        QString error;
        int attempt = 0; // the save under way, 0 for none
        bool offline = false;
        bool refused = false;
        bool conflict = false;
    };
    // The draft for the task or note that has this ID now. The pointers to drafts are good until a
    // signal is emitted or a request is made; the number of a draft stays good.
    Draft *currentDraft(const QString &kind, const QString &id, const QString &field);
    int currentDraftIndex(const QString &kind, const QString &id, const QString &field) const;
    Draft *findDraft(int number);
    Draft *addDraft(const QString &kind, const QString &id, const QString &field, const QString &text,
                    const QString &base);
    void removeDraft(int number);
    void sendDraft(int number);
    void finishDraft(int number, int attempt, bool ok, int revision, const QString &code,
                     const QString &message);
    void draftIsSaved(int number, const QString &saved);
    void judgeRefusal(int number);
    void settleDrafts();
    void updateConflict();
    QString createdAt(const QString &kind, const QString &id) const;
    std::optional<QString> savedText(const Draft &draft) const;
    void patchSavedText(const QString &kind, const QString &id, const QString &field, const QString &text,
                        int revision);

    ServiceClient m_client;
    bool m_connected = false;
    bool m_loaded = false;
    QString m_serviceError;
    QString m_boardId;
    int m_revision = -1;
    QString m_sessionId;
    QString m_notice;

    QVariantList m_columns;
    QVariantList m_tasks;
    QVariantList m_serverTasks;
    QVariantList m_priorities;
    QVariantList m_projects;
    QVariantList m_notes;
    QHash<QString, QVariantMap> m_tasksById;
    QHash<QString, QVariantList> m_activeTasksByColumn;
    QVariantList m_archivedTasks;

    int m_openCount = 0;
    QStringList m_allLabels;
    QVariantList m_knownActors;

    QStringList m_highlightedIds;
    QTimer m_highlightTimer;

    QString m_toastMessage;
    bool m_toastIsError = false;
    QTimer m_toastTimer;

    QList<Draft> m_drafts;
    int m_lastDraft = 0;
    int m_conflictDraft = 0;
    int m_lastAttempt = 0;
    int m_lastCreate = 0;
    QSet<QString> m_deleting; // tasks and notes this user is deleting now
    QVariantMap m_conflict;
};
