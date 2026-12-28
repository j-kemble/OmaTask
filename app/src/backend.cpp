#include "backend.h"
#include "taskrowmodel.h"

#include <QJSValue>
#include <QClipboard>
#include <QDate>
#include <QDateTime>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonValue>
#include <QLocale>
#include <QQmlEngine>
#include <QSet>
#include <QUuid>
#include <algorithm>

#include <utility>

namespace {

QString actorKey(const QVariantMap &actor) {
    if (actor.isEmpty())
        return {};
    if (actor.value("kind").toString() == "user")
        return "user";
    const QString agentId = actor.value("agentId").toString();
    return agentId.isEmpty() ? ("agent:" + actor.value("name").toString()) : agentId;
}

QJsonValue placementToJson(const QVariant &given) {
    // An object made in QML, such as {beforeId: ...}, arrives as a script value.
    const QVariant placement = given.metaType() == QMetaType::fromType<QJSValue>()
                                   ? given.value<QJSValue>().toVariant()
                                   : given;
    if (placement.typeId() == QMetaType::QVariantMap)
        return QJsonObject::fromVariantMap(placement.toMap());
    const QString s = placement.toString();
    return s.isEmpty() ? QJsonValue("bottom") : QJsonValue(s);
}

QJsonValue projectForId(const QVariantList &projects, const QString &projectId) {
    if (projectId.isEmpty())
        return QJsonValue::Null;
    for (const QVariant &v : projects) {
        const QVariantMap p = v.toMap();
        if (p.value("id").toString() == projectId) {
            return QJsonObject{{"id", p.value("id").toString()}, {"name", p.value("name").toString()}};
        }
    }
    return QJsonValue::Null;
}

/** What the service will store for the text in an editor. It trims the titles of tasks only. */
QString wantedText(const QString &kind, const QString &field, const QString &text) {
    return kind == "task" && field == "title" ? text.trimmed() : text;
}

} // namespace

Backend::Backend(QObject *parent) : QObject(parent) {
    static const int taskRowModelType = qmlRegisterType<TaskRowModel>("OmaTask", 1, 0, "TaskRowModel");
    Q_UNUSED(taskRowModelType);

    m_highlightTimer.setSingleShot(true);
    m_highlightTimer.setInterval(2500);
    connect(&m_highlightTimer, &QTimer::timeout, this, [this] {
        if (!m_highlightedIds.isEmpty()) {
            m_highlightedIds.clear();
            emit highlightedChanged();
        }
    });

    m_toastTimer.setSingleShot(true);
    m_toastTimer.setInterval(4000);
    connect(&m_toastTimer, &QTimer::timeout, this, &Backend::dismissToast);

    connect(&m_client, &ServiceClient::connectionChanged, this,
            [this](bool connected, const QString &error) {
                const bool changed = (m_connected != connected) || (m_serviceError != error);
                m_connected = connected;
                m_serviceError = error;
                if (changed)
                    emit connectionChanged();
            });

    connect(&m_client, &ServiceClient::boardEvent, this,
            [this](const QJsonObject &board, const QJsonObject &session, const QJsonObject &change) {
                loadBoardObject(board, session, change);
            });

    connect(&m_client, &ServiceClient::helloReceived, this, [this](const QJsonObject &info) {
        const QJsonObject imp = info.value("import").toObject();
        const QString impErr = imp.value("error").toString().trimmed();
        if (!impErr.isEmpty())
            showToast(tr("Import warning: %1").arg(impErr), true);
    });
}

void Backend::start(const QString &socketPath) {
    if (!socketPath.isEmpty()) {
        m_client.setSocketPath(socketPath);
        emit socketPathChanged();
    }
    m_client.start();
}

void Backend::stop() {
    m_client.stop();
}

QStringList Backend::tones() const {
    return {"muted",  "accent", "warning", "success", "danger", "orange", "yellow",
            "lime",   "teal",   "blue",    "indigo",  "purple", "pink",   "brown"};
}

void Backend::loadBoardObject(const QJsonObject &board, const QJsonObject &session,
                              const QJsonObject &change) {
    if (m_holding) {
        // Only the latest board matters, but every highlight does.
        QJsonArray byAgent = m_held ? m_held->change.value("byAgent").toArray() : QJsonArray();
        for (const QJsonValue &id : change.value("byAgent").toArray())
            byAgent.append(id);
        QJsonObject merged = change;
        merged.insert("byAgent", byAgent);
        m_held = HeldBoard{board, session, merged};
        return;
    }
    m_held.reset();
    const QString incomingId = board.value("id").toString();
    const int incomingRev = board.value("revision").toInt(0);
    const QString incomingSession = session.value("id").toString();

    // Ignore stale snapshots from the same board/session.
    if (m_loaded && incomingId == m_boardId && incomingSession == m_sessionId && incomingRev < m_revision)
        return;

    m_boardId = incomingId;
    m_revision = incomingRev;
    if (!incomingSession.isEmpty())
        m_sessionId = incomingSession;
    m_notice = board.value("notice").isNull() ? QString() : board.value("notice").toString();

    const QVariantList columns = board.value("columns").toArray().toVariantList();
    const bool columnsDiffer = columns != m_columns;
    m_columns = columns;
    m_tasks = board.value("tasks").toArray().toVariantList();
    m_serverTasks = m_tasks;
    const QVariantList priorities = board.value("priorities").toArray().toVariantList();
    const bool prioritiesDiffer = priorities != m_priorities;
    m_priorities = priorities;
    m_projects = board.value("projects").toArray().toVariantList();
    m_notes = board.value("notes").toArray().toVariantList();
    m_loaded = true;

    recomputeDerived();
    if (columnsDiffer)
        emit columnsChanged();
    if (prioritiesDiffer)
        emit prioritiesChanged();
    emit boardChanged();

    const QJsonArray byAgent = change.value("byAgent").toArray();
    if (!byAgent.isEmpty()) {
        QStringList ids;
        ids.reserve(byAgent.size());
        for (const QJsonValue &v : byAgent) {
            if (v.isString())
                ids << v.toString();
        }
        if (!ids.isEmpty()) {
            m_highlightedIds = ids;
            m_highlightTimer.start();
            emit highlightedChanged();
        }
    }

    settleDrafts();
}

void Backend::holdBoard(bool hold) {
    m_holding = hold;
    if (hold || !m_held)
        return;
    // Not now: this is called from the handler of the card that the new board replaces.
    QMetaObject::invokeMethod(
        this,
        [this] {
            if (m_holding || !m_held)
                return;
            const HeldBoard held = *std::exchange(m_held, std::nullopt);
            loadBoardObject(held.board, held.session, held.change);
        },
        Qt::QueuedConnection);
}

void Backend::recomputeDerived() {
    int open = 0;
    QSet<QString> labelSet;
    QHash<QString, QVariantMap> actorMap;

    const QVariantMap userActor{{"kind", "user"}, {"name", tr("You")}};
    actorMap.insert("user", userActor);
    m_tasksById.clear();
    m_tasksById.reserve(m_tasks.size());
    m_activeTasksByColumn.clear();
    m_archivedTasks.clear();

    auto collectActor = [&actorMap](const QVariantMap &actor) {
        if (actor.isEmpty() || actor.value("name").toString().isEmpty())
            return;
        const QString key = actorKey(actor);
        if (!key.isEmpty() && !actorMap.contains(key))
            actorMap.insert(key, actor);
    };

    for (const QVariant &tv : m_tasks) {
        const QVariantMap task = tv.toMap();
        const bool isArchived = !task.value("archivedAt").isNull() && !task.value("archivedAt").toString().isEmpty();
        const bool isDone = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
        const bool isPaused = !task.value("pausedAt").isNull() && !task.value("pausedAt").toString().isEmpty();
        m_tasksById.insert(task.value("id").toString(), task);
        if (isArchived) {
            m_archivedTasks << tv;
        } else {
            m_activeTasksByColumn[task.value("columnId").toString()] << tv;
            if (!isDone && !isPaused)
                ++open;
        }

        for (const QVariant &lv : task.value("labels").toList())
            if (const QString s = lv.toString(); !s.isEmpty())
                labelSet.insert(s);

        collectActor(task.value("assignee").toMap());
        collectActor(task.value("createdBy").toMap());
        for (const QVariant &cv : task.value("comments").toList())
            collectActor(cv.toMap().value("author").toMap());
    }

    m_openCount = open;
    m_allLabels = labelSet.values();
    std::sort(m_allLabels.begin(), m_allLabels.end(),
              [](const QString &a, const QString &b) { return a.compare(b, Qt::CaseInsensitive) < 0; });

    m_knownActors.clear();
    m_knownActors << userActor;
    QList<QVariantMap> agents;
    for (auto it = actorMap.begin(); it != actorMap.end(); ++it) {
        if (it.key() != "user")
            agents << it.value();
    }
    std::sort(agents.begin(), agents.end(), [](const QVariantMap &a, const QVariantMap &b) {
        return a.value("name").toString().compare(b.value("name").toString(), Qt::CaseInsensitive) < 0;
    });
    for (const QVariantMap &a : agents)
        m_knownActors << a;
}

QString Backend::findColumnId(const QString &idOrFormer) const {
    if (idOrFormer.isEmpty())
        return {};
    for (const QVariant &cv : m_columns) {
        const QVariantMap col = cv.toMap();
        if (col.value("id").toString() == idOrFormer)
            return col.value("id").toString();
    }
    for (const QVariant &cv : m_columns) {
        const QVariantMap col = cv.toMap();
        for (const QVariant &f : col.value("formerIds").toList()) {
            if (f.toString() == idOrFormer)
                return col.value("id").toString();
        }
    }
    return {};
}

QString Backend::findPriorityId(const QString &idOrFormer) const {
    if (idOrFormer.isEmpty() || idOrFormer == "none")
        return {};
    for (const QVariant &pv : m_priorities) {
        const QVariantMap p = pv.toMap();
        if (p.value("id").toString() == idOrFormer)
            return p.value("id").toString();
    }
    for (const QVariant &pv : m_priorities) {
        const QVariantMap p = pv.toMap();
        for (const QVariant &f : p.value("formerIds").toList()) {
            if (f.toString() == idOrFormer)
                return p.value("id").toString();
        }
    }
    return {};
}

bool Backend::taskMatchesFilters(const QVariantMap &task, const QString &needle, const QString &projectId,
                                 const QString &assigneeKey, const QStringList &priorityIds,
                                 const QStringList &labels) const {
    if (!projectId.isEmpty()) {
        const QVariantMap proj = task.value("project").toMap();
        if (proj.value("id").toString() != projectId)
            return false;
    }
    if (!assigneeKey.isEmpty()) {
        const QVariantMap assignee = task.value("assignee").toMap();
        if (assigneeKey == "unassigned") {
            if (!assignee.isEmpty())
                return false;
        } else if (actorKey(assignee) != assigneeKey) {
            return false;
        }
    }
    if (!priorityIds.isEmpty()) {
        const QString p = task.value("priority").toString();
        if (!priorityIds.contains(p))
            return false;
    }
    if (!labels.isEmpty()) {
        const QVariantList taskLabels = task.value("labels").toList();
        for (const QString &wanted : labels) {
            if (!taskLabels.contains(wanted))
                return false;
        }
    }
    if (!needle.isEmpty()) {
        QStringList hay;
        hay << task.value("id").toString() << task.value("title").toString()
            << task.value("description").toString() << task.value("project").toMap().value("name").toString()
            << task.value("assignee").toMap().value("name").toString();
        for (const QVariant &lv : task.value("labels").toList())
            hay << lv.toString();
        if (!hay.join('\n').toLower().contains(needle))
            return false;
    }
    return true;
}

QVariantList Backend::tasksForColumn(const QString &columnId, const QString &query, const QString &projectId,
                                     const QString &assigneeKey, const QStringList &priorityIds,
                                     const QStringList &labels) const {
    const QString resolved = findColumnId(columnId);
    const QString target = resolved.isEmpty() ? columnId : resolved;
    QVariantList result;
    const auto column = m_activeTasksByColumn.constFind(target);
    if (column == m_activeTasksByColumn.cend())
        return result;
    const QString needle = query.trimmed().toLower();
    for (const QVariant &tv : column.value()) {
        const QVariantMap task = tv.toMap();
        if (taskMatchesFilters(task, needle, projectId, assigneeKey, priorityIds, labels))
            result << task;
    }
    return result;
}

QVariantList Backend::archivedTasks(const QString &query, const QString &projectId,
                                    const QString &assigneeKey, const QStringList &priorityIds,
                                    const QStringList &labels) const {
    const QString needle = query.trimmed().toLower();
    QVariantList result;
    for (const QVariant &tv : m_archivedTasks) {
        const QVariantMap task = tv.toMap();
        if (taskMatchesFilters(task, needle, projectId, assigneeKey, priorityIds, labels))
            result << task;
    }
    return result;
}

QVariantMap Backend::taskById(const QString &taskId) const {
    return m_tasksById.value(taskId);
}

QVariantMap Backend::columnById(const QString &columnId) const {
    const QString id = findColumnId(columnId);
    for (const QVariant &cv : m_columns) {
        const QVariantMap col = cv.toMap();
        if (col.value("id").toString() == id)
            return col;
    }
    return {};
}

QVariantMap Backend::priorityById(const QString &priorityId) const {
    const QString id = findPriorityId(priorityId);
    if (id.isEmpty())
        return {};
    for (const QVariant &pv : m_priorities) {
        const QVariantMap p = pv.toMap();
        if (p.value("id").toString() == id)
            return p;
    }
    return {};
}

QVariantMap Backend::noteById(const QString &noteId) const {
    for (const QVariant &nv : m_notes) {
        const QVariantMap note = nv.toMap();
        if (note.value("id").toString() == noteId)
            return note;
    }
    return {};
}

QVariantList Backend::openBlockersForTask(const QString &taskId) const {
    const QVariantMap task = taskById(taskId);
    const QVariantList blockedBy = task.value("blockedBy").toList();
    if (blockedBy.isEmpty())
        return {};
    QVariantList result;
    for (const QVariant &idVar : blockedBy) {
        const QVariantMap other = taskById(idVar.toString());
        if (other.isEmpty())
            continue;
        const bool done = !other.value("completedAt").isNull() && !other.value("completedAt").toString().isEmpty();
        const bool archived = !other.value("archivedAt").isNull() && !other.value("archivedAt").toString().isEmpty();
        if (!done && !archived)
            result << other;
    }
    return result;
}

QVariantList Backend::blocksForTask(const QString &taskId) const {
    QVariantList result;
    for (const QVariant &tv : m_tasks) {
        const QVariantMap other = tv.toMap();
        if (other.value("blockedBy").toList().contains(taskId))
            result << other;
    }
    return result;
}

QVariantList Backend::blockerCandidatesForTask(const QString &taskId) const {
    const QVariantMap task = taskById(taskId);
    const QVariantList currentBlockers = task.value("blockedBy").toList();
    QVariantList result;
    for (const QVariant &tv : m_tasks) {
        const QVariantMap other = tv.toMap();
        const QString otherId = other.value("id").toString();
        if (otherId == taskId)
            continue;
        const bool already = currentBlockers.contains(otherId);
        const bool done = !other.value("completedAt").isNull() && !other.value("completedAt").toString().isEmpty();
        const bool archived = !other.value("archivedAt").isNull() && !other.value("archivedAt").toString().isEmpty();
        const bool reverses = other.value("blockedBy").toList().contains(taskId);
        if (already || (!done && !archived && !reverses))
            result << other;
    }
    return result;
}

bool Backend::canToggleDone(const QString &taskId) const {
    const QVariantMap task = taskById(taskId);
    if (task.isEmpty())
        return false;
    const bool done = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
    for (const QVariant &cv : m_columns) {
        const bool colDone = cv.toMap().value("done").toBool();
        if (done ? !colDone : colDone)
            return true;
    }
    return false;
}

QColor Backend::toneColor(const QString &tone, bool light, const QVariantMap &themeColors) const {
    auto themeCol = [&](const QString &key, const char *fallback) {
        const QVariant v = themeColors.value(key);
        return v.canConvert<QColor>() && v.value<QColor>().isValid() ? v.value<QColor>() : QColor(fallback);
    };
    if (tone == "muted")
        return themeCol("muted", "#707880");
    if (tone == "accent")
        return themeCol("accent", "#FFD60A");
    if (tone == "warning")
        return themeCol("yellow", "#e0af68");
    if (tone == "success")
        return themeCol("green", "#9ece6a");
    if (tone == "danger")
        return themeCol("red", "#f7768e");

    static const QHash<QString, QPair<const char *, const char *>> palette{
        {"orange", {"#fb923c", "#ea580c"}}, {"yellow", {"#facc15", "#b88a00"}},
        {"lime", {"#a3e635", "#5a8f0c"}},   {"teal", {"#2dd4bf", "#0d9488"}},
        {"blue", {"#60a5fa", "#2563eb"}},   {"indigo", {"#818cf8", "#4338ca"}},
        {"purple", {"#c084fc", "#9333ea"}}, {"pink", {"#f472b6", "#db2777"}},
        {"brown", {"#b98a62", "#7c4a1e"}},
    };
    if (palette.contains(tone)) {
        const auto pair = palette.value(tone);
        return QColor(light ? pair.second : pair.first);
    }
    return themeCol("muted", "#707880");
}

QString Backend::formatDueDate(const QString &dueDate) const {
    const QDate date = QDate::fromString(dueDate, Qt::ISODate);
    if (!date.isValid())
        return dueDate;
    const QDate today = QDate::currentDate();
    if (date == today)
        return tr("Today");
    if (date == today.addDays(1))
        return tr("Tomorrow");
    if (date == today.addDays(-1))
        return tr("Yesterday");
    const QLocale loc;
    return date.year() == today.year() ? loc.toString(date, "MMM d") : loc.toString(date, "MMM d, yyyy");
}

int Backend::dueDateUrgency(const QString &dueDate) const {
    const QDate date = QDate::fromString(dueDate, Qt::ISODate);
    if (!date.isValid())
        return 0;
    const QDate today = QDate::currentDate();
    if (date < today)
        return 2;
    if (date == today)
        return 1;
    return 0;
}

QString Backend::formatAgo(const QString &isoTimestamp) const {
    const QDateTime dt = QDateTime::fromString(isoTimestamp, Qt::ISODateWithMs);
    const QDateTime parsed = dt.isValid() ? dt : QDateTime::fromString(isoTimestamp, Qt::ISODate);
    if (!parsed.isValid())
        return isoTimestamp;
    const qint64 secs = parsed.secsTo(QDateTime::currentDateTimeUtc());
    if (secs < 60)
        return tr("just now");
    if (secs < 3600)
        return tr("%1m ago").arg(secs / 60);
    if (secs < 86400)
        return tr("%1h ago").arg(secs / 3600);
    if (secs < 86400 * 14)
        return tr("%1d ago").arg(secs / 86400);
    return QLocale().toString(parsed.toLocalTime().date(), QLocale::ShortFormat);
}

QString Backend::noteLabel(const QVariantMap &note) const {
    const QString title = note.value("title").toString().trimmed();
    if (!title.isEmpty())
        return title.left(200);
    const QString body = note.value("body").toString().trimmed();
    const QString firstLine = body.section('\n', 0, 0).trimmed();
    return firstLine.isEmpty() ? tr("Untitled note") : firstLine.left(200);
}

QVariantList Backend::calendarDays(int year, int month) const {
    const QDate first(year, month, 1);
    if (!first.isValid())
        return {};
    // Monday-first grid (6 weeks = 42 cells).
    const int offset = first.dayOfWeek() - 1;
    QDate cursor = first.addDays(-offset);
    QVariantList out;
    out.reserve(42);
    for (int i = 0; i < 42; ++i) {
        out << QVariantMap{{"key", cursor.toString(Qt::ISODate)},
                           {"day", cursor.day()},
                           {"inMonth", cursor.month() == month},
                           {"valid", cursor >= QDate(1970, 1, 1)}};
        cursor = cursor.addDays(1);
    }
    return out;
}

QString Backend::monthLabel(int year, int month) const {
    const QDate first(year, month, 1);
    return first.isValid() ? QLocale().toString(first, "MMMM yyyy") : QString();
}

QString Backend::todayDateString() const {
    return QDate::currentDate().toString(Qt::ISODate);
}

QString Backend::addDaysToToday(int days) const {
    return QDate::currentDate().addDays(days).toString(Qt::ISODate);
}

void Backend::copyToClipboard(const QString &text) {
    if (auto *cb = QGuiApplication::clipboard()) {
        cb->setText(text);
        const QString line = text.simplified();
        showToast(tr("Copied %1").arg(line.size() > 60 ? line.left(60) + QChar(0x2026) : line), false);
    }
}

QJsonObject Backend::buildOrigin(const QStringList &targetIds) const {
    QJsonObject targets;
    for (const QString &id : targetIds) {
        if (const QVariantMap t = taskById(id); !t.isEmpty()) {
            targets.insert(id, t.value("createdAt").toString());
        } else if (const QVariantMap n = noteById(id); !n.isEmpty()) {
            targets.insert(id, n.value("createdAt").toString());
        }
    }
    return QJsonObject{
        {"mutationId", QUuid::createUuid().toString(QUuid::WithoutBraces)},
        {"boardId", m_boardId},
        {"sessionId", m_sessionId},
        {"since", std::max(0, m_revision)},
        {"targets", targets},
    };
}

void Backend::applyOp(const QJsonObject &op, const QStringList &targetIds,
                      std::function<void(bool, const QJsonObject &, const QString &, const QString &)> onDone) {
    if (!m_connected) {
        showToast(tr("The OmaTask service is not running."), true);
        if (onDone)
            onDone(false, {}, "disconnected", tr("The OmaTask service is not running."));
        return;
    }
    QJsonObject params{{"op", op}};
    if (!m_boardId.isEmpty() && !m_sessionId.isEmpty())
        params.insert("origin", buildOrigin(targetIds));

    m_client.sendRequest(
        "apply", params,
        [this, onDone = std::move(onDone)](bool ok, const QJsonObject &res, const QString &code,
                                           const QString &msg) {
            if (!ok) {
                if (m_tasks != m_serverTasks) {
                    m_tasks = m_serverTasks;
                    recomputeDerived();
                    emit boardChanged();
                }
                if (!msg.isEmpty())
                    showToast(msg, true);
            }
            if (onDone)
                onDone(ok, res, code, msg);
        });
}

QString Backend::createdAt(const QString &kind, const QString &id) const {
    return (kind == "note" ? noteById(id) : taskById(id)).value("createdAt").toString();
}

QString Backend::itemKey(const QString &kind, const QString &id) const {
    return QStringList{m_boardId, kind, id, createdAt(kind, id)}.join('\n');
}

int Backend::currentDraftIndex(const QString &kind, const QString &id, const QString &field) const {
    for (int i = 0; i < m_drafts.size(); ++i) {
        const Draft &draft = m_drafts[i];
        if (draft.id == id && draft.field == field && draft.kind == kind && draft.boardId == m_boardId
            && draft.createdAt == createdAt(kind, id))
            return i;
    }
    return -1;
}

Backend::Draft *Backend::currentDraft(const QString &kind, const QString &id, const QString &field) {
    const int index = currentDraftIndex(kind, id, field);
    return index < 0 ? nullptr : &m_drafts[index];
}

Backend::Draft *Backend::findDraft(int number) {
    for (Draft &draft : m_drafts) {
        if (draft.number == number)
            return &draft;
    }
    return nullptr;
}

Backend::Draft *Backend::addDraft(const QString &kind, const QString &id, const QString &field,
                                  const QString &text, const QString &base) {
    Draft draft;
    draft.number = ++m_lastDraft;
    draft.kind = kind;
    draft.id = id;
    draft.field = field;
    draft.boardId = m_boardId;
    draft.createdAt = createdAt(kind, id);
    draft.text = text;
    draft.base = base;
    m_drafts.append(draft);
    return &m_drafts.last();
}

void Backend::removeDraft(int number) {
    m_drafts.removeIf([number](const Draft &draft) { return draft.number == number; });
}

/**
 * The text on the board as far as this app knows, or nothing when the task or note is gone, also when
 * another one has its ID.
 */
std::optional<QString> Backend::savedText(const Draft &draft) const {
    const QVariantMap item = draft.kind == "note" ? noteById(draft.id) : taskById(draft.id);
    if (item.isEmpty() || draft.boardId != m_boardId || draft.createdAt != item.value("createdAt").toString())
        return std::nullopt;
    return draft.field == "comment" ? QString() : item.value(draft.field).toString();
}

QVariantMap Backend::draft(const QString &kind, const QString &id, const QString &field) const {
    const int index = currentDraftIndex(kind, id, field);
    if (index < 0)
        return {};
    const Draft &draft = m_drafts[index];
    return QVariantMap{{"text", draft.text},
                       {"base", draft.base},
                       {"error", draft.error},
                       {"saving", draft.attempt != 0}};
}

void Backend::stashDraft(const QString &kind, const QString &id, const QString &field, const QString &text,
                         const QString &base) {
    if (id.isEmpty())
        return;
    if (Draft *draft = currentDraft(kind, id, field)) {
        draft->text = text;
        if (draft->attempt || text != draft->base)
            return;
        removeDraft(draft->number);
    } else {
        if (text == base)
            return;
        addDraft(kind, id, field, text, base);
    }
    emit draftsChanged();
    updateConflict();
}

void Backend::saveDraft(const QString &kind, const QString &id, const QString &field, const QString &text,
                        const QString &base) {
    if (id.isEmpty())
        return;
    const QString wanted = wantedText(kind, field, text);
    Draft *draft = currentDraft(kind, id, field);
    if (!draft) {
        if (wanted == base) {
            emit draftSaved(kind, id, field, base);
            return;
        }
        draft = addDraft(kind, id, field, text, base);
    }
    draft->text = text;
    draft->wanted = wanted;
    // The save under way, or the user's answer about the conflict, is followed by this one.
    if (draft->attempt)
        return;
    if (draft->conflict)
        updateConflict();
    else if (wanted == draft->base)
        draftIsSaved(draft->number, wanted);
    else
        sendDraft(draft->number);
}

void Backend::discardDraft(const QString &kind, const QString &id, const QString &field) {
    const Draft *draft = currentDraft(kind, id, field);
    if (!draft)
        return;
    removeDraft(draft->number);
    emit draftsChanged();
    updateConflict();
}

void Backend::sendComment(const QString &taskId) {
    Draft *draft = currentDraft("task", taskId, "comment");
    if (!draft || draft->attempt || draft->text.trimmed().isEmpty() || !savedText(*draft))
        return;
    draft->wanted = draft->text.trimmed();
    draft->text.clear();
    sendDraft(draft->number);
}

void Backend::sendDraft(int number) {
    Draft *draft = findDraft(number);
    // The board now can have something else under this ID.
    if (!draft || draft->attempt || !draft->wanted || !savedText(*draft))
        return;
    const QString kind = draft->kind, id = draft->id, field = draft->field;
    const int attempt = ++m_lastAttempt;
    draft->attempt = attempt;
    draft->sent = *draft->wanted;
    draft->offline = draft->refused = draft->conflict = false;
    draft->error.clear();

    QJsonObject op;
    if (field == "comment") {
        op = QJsonObject{{"type", "comment.add"}, {"taskId", id}, {"body", draft->sent}};
    } else {
        const QJsonObject text{{field, draft->sent}};
        const QJsonObject expect{{field, draft->base}};
        op = kind == "note" ? QJsonObject{{"type", "note.update"}, {"noteId", id}, {field, draft->sent}, {"expect", expect}}
                            : QJsonObject{{"type", "task.update"}, {"taskId", id}, {"fields", text}, {"expect", expect}};
    }
    // Before the signal, so that the origin names the board and item that were just checked.
    applyOp(op, {id},
            [this, number, attempt](bool ok, const QJsonObject &result, const QString &code,
                                    const QString &message) {
                finishDraft(number, attempt, ok, result.value("revision").toInt(), code, message);
            });
    emit draftsChanged();
}

void Backend::finishDraft(int number, int attempt, bool ok, int revision, const QString &code,
                          const QString &message) {
    Draft *draft = findDraft(number);
    // Discarded meanwhile.
    if (!draft || draft->attempt != attempt)
        return;
    const QString kind = draft->kind, id = draft->id, field = draft->field;
    if (ok) {
        const QString sent = draft->sent;
        if (field != "comment" && savedText(*draft))
            patchSavedText(kind, id, field, sent, revision);
        draftIsSaved(number, sent);
        return;
    }
    draft->attempt = 0;
    draft->error = message.isEmpty() ? tr("The OmaTask service is not running.") : message;
    draft->offline = code == "disconnected";
    draft->refused = code == "refused";
    if (field == "comment") {
        draft->text = draft->text.isEmpty() ? draft->sent : draft->sent + ' ' + draft->text;
        draft->wanted.reset();
    }
    if (draft->refused) {
        judgeRefusal(number);
        draft = findDraft(number);
        if (!draft || !draft->refused)
            return; // The same text was saved already.
    }
    // The editor with this ID can be that of another task or note by now.
    const bool shown = savedText(*draft).has_value();
    emit draftsChanged();
    if (shown)
        emit draftFailed(kind, id, field);
    updateConflict();
}

/** The board has `saved`. What was typed since then stays a draft, and is sent if it was to be saved. */
void Backend::draftIsSaved(int number, const QString &saved) {
    Draft *draft = findDraft(number);
    if (!draft)
        return;
    const QString kind = draft->kind, id = draft->id, field = draft->field;
    const bool shown = savedText(*draft).has_value();
    draft->attempt = 0;
    draft->offline = draft->refused = draft->conflict = false;
    draft->error.clear();
    if (field != "comment")
        draft->base = saved;
    if (draft->wanted == saved)
        draft->wanted.reset();
    if (!draft->wanted && wantedText(kind, field, draft->text) == draft->base)
        removeDraft(number);
    emit draftsChanged();
    if (shown)
        emit draftSaved(kind, id, field, saved);
    sendDraft(number);
    updateConflict();
}

/**
 * The service refuses a text that is too long as well as one whose saved version changed. Only the
 * second is a conflict. The board that shows it can arrive after the refusal, so this runs again then.
 */
void Backend::judgeRefusal(int number) {
    Draft *draft = findDraft(number);
    if (!draft)
        return;
    const std::optional<QString> saved = savedText(*draft);
    if (saved && draft->wanted && *saved == *draft->wanted) {
        draftIsSaved(number, *saved);
        return;
    }
    draft->conflict = !saved || (draft->field != "comment" && *saved != draft->base);
}

/** Looks at the drafts again now that there is another board. */
void Backend::settleDrafts() {
    if (m_drafts.isEmpty())
        return;
    const QList<Draft> before = m_drafts;
    for (const Draft &old : before) {
        Draft *draft = findDraft(old.number);
        if (!draft || draft->attempt || (m_deleting.contains(old.id) && old.boardId == m_boardId))
            continue;
        if (!savedText(*draft))
            draft->conflict = true;
        else if (draft->offline && draft->wanted && m_connected)
            sendDraft(old.number);
        else if (draft->refused || draft->conflict)
            judgeRefusal(old.number);
    }
    updateConflict();
}

void Backend::updateConflict() {
    QVariantMap next;
    m_conflictDraft = 0;
    for (const Draft &draft : std::as_const(m_drafts)) {
        if (!draft.conflict)
            continue;
        const std::optional<QString> saved = savedText(draft);
        m_conflictDraft = draft.number;
        next = QVariantMap{{"kind", draft.kind},
                           {"id", draft.id},
                           {"field", draft.field},
                           {"localValue", saved ? draft.wanted.value_or(draft.text) : draft.text},
                           {"remoteValue", saved.value_or(QString())},
                           {"missing", !saved},
                           {"message", saved ? draft.error : tr("This item was deleted while you were editing it.")}};
        break;
    }
    if (next == m_conflict)
        return;
    m_conflict = next;
    emit conflictChanged();
}

/**
 * Shows a saved text without waiting for the board that has it. Until then an editor would see the
 * old text on the board and take it for someone else's change.
 */
void Backend::patchSavedText(const QString &kind, const QString &id, const QString &field, const QString &text,
                             int revision) {
    if (revision <= m_revision)
        return;
    auto patch = [&](QVariantList &items) {
        for (QVariant &item : items) {
            QVariantMap values = item.toMap();
            if (values.value("id").toString() != id)
                continue;
            values.insert(field, text);
            item = values;
            return true;
        }
        return false;
    };
    if (kind == "note") {
        if (!patch(m_notes))
            return;
    } else {
        patch(m_serverTasks);
        if (!patch(m_tasks))
            return;
        recomputeDerived();
    }
    emit boardChanged();
}

int Backend::createTask(const QString &title, const QString &columnId, const QString &description,
                        const QString &priority, const QString &projectId, const QString &dueDate,
                        const QStringList &labels, const QVariant &placement) {
    const QString clean = title.trimmed();
    if (clean.isEmpty())
        return 0;
    QJsonObject fields{{"title", clean}};
    if (!description.isEmpty())
        fields.insert("description", description);
    if (!priority.isEmpty())
        fields.insert("priority", priority);
    if (!projectId.isEmpty())
        fields.insert("project", projectForId(m_projects, projectId));
    if (!dueDate.isEmpty())
        fields.insert("dueDate", dueDate);
    if (!labels.isEmpty())
        fields.insert("labels", QJsonArray::fromStringList(labels));

    QJsonObject op{{"type", "task.create"}, {"fields", fields}, {"placement", placementToJson(placement)}};
    if (!columnId.isEmpty())
        op.insert("columnId", columnId);

    const int token = ++m_lastCreate;
    applyOp(op, {}, [this, token](bool ok, const QJsonObject &, const QString &, const QString &message) {
        // Queued: without a connection this runs before the caller has the token.
        QMetaObject::invokeMethod(
            this, [this, token, ok, message] { emit taskCreateFinished(token, ok, message); },
            Qt::QueuedConnection);
    });
    return token;
}

void Backend::updateTaskFields(const QString &taskId, const QVariantMap &fields) {
    if (taskId.isEmpty() || fields.isEmpty())
        return;
    QJsonObject jsonFields;
    for (auto it = fields.begin(); it != fields.end(); ++it) {
        if (it.key() == "projectId") {
            jsonFields.insert("project", projectForId(m_projects, it.value().toString()));
        } else if (it.value().isNull() || !it.value().isValid()) {
            jsonFields.insert(it.key(), QJsonValue::Null);
        } else if (it.key() == "dueDate" && it.value().toString().isEmpty()) {
            jsonFields.insert("dueDate", QJsonValue::Null);
        } else if (it.key() == "assignee" && it.value().toMap().isEmpty()) {
            jsonFields.insert("assignee", QJsonValue::Null);
        } else {
            jsonFields.insert(it.key(), QJsonValue::fromVariant(it.value()));
        }
    }
    applyOp(QJsonObject{{"type", "task.update"}, {"taskId", taskId}, {"fields", jsonFields}}, {taskId});
}

void Backend::updateTaskLabels(const QString &taskId, const QStringList &addLabels,
                               const QStringList &removeLabels) {
    if (taskId.isEmpty() || (addLabels.isEmpty() && removeLabels.isEmpty()))
        return;
    QJsonObject op{{"type", "task.update"}, {"taskId", taskId}};
    if (!addLabels.isEmpty())
        op.insert("addLabels", QJsonArray::fromStringList(addLabels));
    if (!removeLabels.isEmpty())
        op.insert("removeLabels", QJsonArray::fromStringList(removeLabels));
    applyOp(op, {taskId});
}

void Backend::updateTaskBlockers(const QString &taskId, const QStringList &addBlockers,
                                 const QStringList &removeBlockers) {
    if (taskId.isEmpty() || (addBlockers.isEmpty() && removeBlockers.isEmpty()))
        return;
    QJsonObject op{{"type", "task.update"}, {"taskId", taskId}};
    if (!addBlockers.isEmpty())
        op.insert("addBlockers", QJsonArray::fromStringList(addBlockers));
    if (!removeBlockers.isEmpty())
        op.insert("removeBlockers", QJsonArray::fromStringList(removeBlockers));
    applyOp(op, {taskId});
}

void Backend::applyOptimisticMove(const QString &taskId, const QString &columnId,
                                  const QJsonValue &placement) {
    int fromIndex = -1;
    for (int i = 0; i < m_tasks.size(); ++i) {
        if (m_tasks[i].toMap().value("id").toString() == taskId) {
            fromIndex = i;
            break;
        }
    }
    if (fromIndex < 0)
        return;

    QVariantMap moved = m_tasks.takeAt(fromIndex).toMap();
    const QString targetCol = columnId.isEmpty() ? moved.value("columnId").toString() : columnId;
    moved.insert("columnId", targetCol);

    int insertAt = m_tasks.size();
    if (placement.isString() && placement.toString() == "top") {
        insertAt = 0;
        for (int i = 0; i < m_tasks.size(); ++i) {
            if (m_tasks[i].toMap().value("columnId").toString() == targetCol) {
                insertAt = i;
                break;
            }
        }
    } else if (placement.isObject()) {
        const QJsonObject p = placement.toObject();
        const bool before = p.contains("beforeId");
        const QString anchorId = before ? p.value("beforeId").toString() : p.value("afterId").toString();
        for (int i = 0; i < m_tasks.size(); ++i) {
            if (m_tasks[i].toMap().value("id").toString() == anchorId) {
                insertAt = before ? i : i + 1;
                break;
            }
        }
    }
    m_tasks.insert(insertAt, moved);
    recomputeDerived();
    emit boardChanged();
}

void Backend::moveTask(const QString &taskId, const QString &columnId, const QVariant &placement) {
    if (taskId.isEmpty())
        return;
    const QJsonValue place = placementToJson(placement);
    QJsonObject op{{"type", "task.move"}, {"taskId", taskId}, {"placement", place}};
    if (!columnId.isEmpty())
        op.insert("columnId", columnId);
    if (m_connected)
        applyOptimisticMove(taskId, columnId, place);
    applyOp(op, {taskId});
}

void Backend::toggleTaskDone(const QString &taskId) {
    const QVariantMap task = taskById(taskId);
    if (task.isEmpty())
        return;
    const bool isDone = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
    QString targetColumnId;
    if (isDone) {
        const QString prev = findColumnId(task.value("completedFrom").toString());
        if (!prev.isEmpty() && !columnById(prev).value("done").toBool()) {
            targetColumnId = prev;
        } else {
            for (const QVariant &cv : m_columns) {
                if (!cv.toMap().value("done").toBool()) {
                    targetColumnId = cv.toMap().value("id").toString();
                    break;
                }
            }
        }
    } else {
        for (const QVariant &cv : m_columns) {
            if (cv.toMap().value("done").toBool()) {
                targetColumnId = cv.toMap().value("id").toString();
                break;
            }
        }
    }
    if (!targetColumnId.isEmpty())
        moveTask(taskId, targetColumnId, "top");
}

void Backend::toggleTaskPaused(const QString &taskId) {
    const QVariantMap task = taskById(taskId);
    if (task.isEmpty())
        return;
    const bool isArchived = !task.value("archivedAt").isNull() && !task.value("archivedAt").toString().isEmpty();
    const bool isDone = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
    if (isArchived || isDone)
        return;
    const bool isPaused = !task.value("pausedAt").isNull() && !task.value("pausedAt").toString().isEmpty();
    applyOp(QJsonObject{{"type", isPaused ? "task.resume" : "task.pause"},
                        {"taskIds", QJsonArray{taskId}}},
            {taskId});
}

QVariantMap Backend::columnPauseCounts(const QString &columnId) const {
    const QString target = findColumnId(columnId);
    int active = 0;
    int paused = 0;
    if (!target.isEmpty()) {
        const auto it = m_activeTasksByColumn.constFind(target);
        if (it != m_activeTasksByColumn.cend()) {
            for (const QVariant &tv : it.value()) {
                const QVariantMap task = tv.toMap();
                const bool isDone = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
                if (isDone)
                    continue;
                const bool isPaused = !task.value("pausedAt").isNull() && !task.value("pausedAt").toString().isEmpty();
                if (isPaused)
                    ++paused;
                else
                    ++active;
            }
        }
    }
    return {{"active", active}, {"paused", paused}};
}

void Backend::setColumnPaused(const QString &columnId, bool paused) {
    const QVariantMap column = columnById(columnId);
    if (column.isEmpty() || column.value("done").toBool())
        return;
    const QString target = column.value("id").toString();
    const auto it = m_activeTasksByColumn.constFind(target);
    if (it == m_activeTasksByColumn.cend())
        return;
    QStringList ids;
    for (const QVariant &tv : it.value()) {
        const QVariantMap task = tv.toMap();
        const bool isDone = !task.value("completedAt").isNull() && !task.value("completedAt").toString().isEmpty();
        if (isDone)
            continue;
        const bool isPaused = !task.value("pausedAt").isNull() && !task.value("pausedAt").toString().isEmpty();
        if (isPaused != paused)
            ids << task.value("id").toString();
    }
    if (ids.isEmpty())
        return;
    applyOp(QJsonObject{{"type", paused ? "task.pause" : "task.resume"},
                        {"taskIds", QJsonArray::fromStringList(ids)}},
            ids);
}

void Backend::archiveTasks(const QStringList &taskIds) {
    if (!taskIds.isEmpty())
        applyOp(QJsonObject{{"type", "task.archive"}, {"taskIds", QJsonArray::fromStringList(taskIds)}},
                taskIds);
}

void Backend::restoreTasks(const QStringList &taskIds) {
    if (!taskIds.isEmpty())
        applyOp(QJsonObject{{"type", "task.restore"}, {"taskIds", QJsonArray::fromStringList(taskIds)}},
                taskIds);
}

void Backend::deleteTasks(const QStringList &taskIds) {
    if (!taskIds.isEmpty())
        applyDelete(QJsonObject{{"type", "task.delete"}, {"taskIds", QJsonArray::fromStringList(taskIds)}},
                    taskIds);
}

/** Drafts go with the items the user deletes, and stay when the service refuses. */
void Backend::applyDelete(const QJsonObject &op, const QStringList &ids) {
    for (const QString &id : ids)
        m_deleting.insert(id);
    applyOp(op, ids, [this, ids, boardId = m_boardId](bool ok, const QJsonObject &, const QString &, const QString &) {
        for (const QString &id : ids)
            m_deleting.remove(id);
        const auto belongs = [&](const Draft &draft) { return draft.boardId == boardId && ids.contains(draft.id); };
        if (ok && m_drafts.removeIf(belongs) > 0)
            emit draftsChanged();
        settleDrafts();
        updateConflict();
    });
}

void Backend::deleteComment(const QString &taskId, const QString &commentId) {
    if (taskId.isEmpty() || commentId.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "comment.delete"}, {"taskId", taskId}, {"commentId", commentId}}, {taskId});
}

void Backend::addChecklistItem(const QString &taskId, const QString &text) {
    const QString trimmed = text.trimmed();
    if (taskId.isEmpty() || trimmed.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "checklist.add"}, {"taskId", taskId}, {"text", trimmed}}, {taskId});
}

void Backend::updateChecklistItem(const QString &taskId, const QString &itemId, const QVariant &text,
                                  const QVariant &done, const QString &expectText) {
    if (taskId.isEmpty() || itemId.isEmpty())
        return;
    QJsonObject op{{"type", "checklist.update"}, {"taskId", taskId}, {"itemId", itemId}};
    if (text.isValid() && !text.isNull())
        op.insert("text", text.toString().trimmed());
    if (done.isValid() && !done.isNull())
        op.insert("done", done.toBool());
    if (!expectText.isEmpty())
        op.insert("expectText", expectText);
    applyOp(op, {taskId});
}

void Backend::removeChecklistItem(const QString &taskId, const QString &itemId) {
    if (taskId.isEmpty() || itemId.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "checklist.remove"}, {"taskId", taskId}, {"itemId", itemId}}, {taskId});
}

void Backend::createColumn(const QString &name, const QString &tone, bool done, int wipLimit) {
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty())
        return;
    QJsonObject op{{"type", "column.create"},
                   {"name", trimmed},
                   {"tone", tone.isEmpty() ? "muted" : tone},
                   {"done", done},
                   {"wipLimit", wipLimit > 0 ? QJsonValue(wipLimit) : QJsonValue::Null}};
    applyOp(op, {}, [this](bool ok, const QJsonObject &res, const QString &, const QString &) {
        if (ok) {
            const QString columnId = res.value("columnId").toString();
            if (!columnId.isEmpty())
                emit columnCreated(columnId);
        }
    });
}

void Backend::updateColumn(const QString &columnId, const QString &name, const QString &tone, bool done,
                           int wipLimit) {
    const QString trimmed = name.trimmed();
    if (columnId.isEmpty() || trimmed.isEmpty())
        return;
    QJsonObject op{{"type", "column.update"},
                   {"columnId", columnId},
                   {"name", trimmed},
                   {"tone", tone.isEmpty() ? "muted" : tone},
                   {"done", done},
                   {"wipLimit", wipLimit > 0 ? QJsonValue(wipLimit) : QJsonValue::Null}};
    applyOp(op);
}

void Backend::moveColumn(const QString &columnId, int index) {
    if (columnId.isEmpty() || index < 0)
        return;
    applyOp(QJsonObject{{"type", "column.move"}, {"columnId", columnId}, {"index", index}});
}

void Backend::deleteColumn(const QString &columnId, const QString &moveTasksTo) {
    if (columnId.isEmpty())
        return;
    QJsonObject op{{"type", "column.delete"}, {"columnId", columnId}};
    if (!moveTasksTo.isEmpty())
        op.insert("moveTasksTo", moveTasksTo);
    applyOp(op);
}

void Backend::createPriority(const QString &name, const QString &tone) {
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "priority.create"},
                        {"name", trimmed},
                        {"tone", tone.isEmpty() ? "muted" : tone}});
}

void Backend::updatePriority(const QString &priorityId, const QString &name, const QString &tone) {
    const QString trimmed = name.trimmed();
    if (priorityId.isEmpty() || trimmed.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "priority.update"},
                        {"priorityId", priorityId},
                        {"name", trimmed},
                        {"tone", tone.isEmpty() ? "muted" : tone}});
}

void Backend::movePriority(const QString &priorityId, int index) {
    if (priorityId.isEmpty() || index < 0)
        return;
    applyOp(QJsonObject{{"type", "priority.move"}, {"priorityId", priorityId}, {"index", index}});
}

void Backend::deletePriority(const QString &priorityId, const QString &moveTasksTo) {
    if (priorityId.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "priority.delete"},
                        {"priorityId", priorityId},
                        {"moveTasksTo", moveTasksTo.isEmpty() ? "none" : moveTasksTo}});
}

void Backend::createProject(const QString &name, const QString &path) {
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty())
        return;
    QJsonObject op{{"type", "project.create"}, {"name", trimmed}};
    if (!path.trimmed().isEmpty())
        op.insert("path", path.trimmed());
    applyOp(op);
}

void Backend::updateProject(const QString &projectId, const QString &name, const QString &path) {
    const QString trimmed = name.trimmed();
    if (projectId.isEmpty() || trimmed.isEmpty())
        return;
    QJsonObject op{{"type", "project.update"},
                   {"projectId", projectId},
                   {"name", trimmed},
                   {"path", path.trimmed().isEmpty() ? QJsonValue::Null : QJsonValue(path.trimmed())}};
    applyOp(op);
}

void Backend::deleteProject(const QString &projectId) {
    if (projectId.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "project.delete"}, {"projectId", projectId}});
}

void Backend::createNote(const QString &title, const QString &body) {
    applyOp(QJsonObject{{"type", "note.create"}, {"title", title}, {"body", body}}, {},
            [this](bool ok, const QJsonObject &res, const QString &, const QString &) {
                if (ok) {
                    const QString noteId = res.value("noteId").toString();
                    if (!noteId.isEmpty())
                        emit noteCreated(noteId);
                }
            });
}

void Backend::deleteNote(const QString &noteId) {
    if (noteId.isEmpty())
        return;
    applyDelete(QJsonObject{{"type", "note.delete"}, {"noteId", noteId}}, {noteId});
}

void Backend::dismissNotice() {
    if (m_notice.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "notice.dismiss"}, {"text", m_notice}});
}

void Backend::showToast(const QString &message, bool isError) {
    m_toastMessage = message;
    m_toastIsError = isError;
    emit toastChanged();
    m_toastTimer.start();
}

void Backend::dismissToast() {
    if (m_toastMessage.isEmpty())
        return;
    m_toastMessage.clear();
    m_toastIsError = false;
    emit toastChanged();
}

void Backend::clearConflict() {
    const Draft *draft = findDraft(m_conflictDraft);
    if (!draft)
        return;
    const Draft dropped = *draft;
    const bool shown = savedText(dropped).has_value();
    removeDraft(dropped.number);
    emit draftsChanged();
    if (shown)
        emit draftDiscarded(dropped.kind, dropped.id, dropped.field);
    updateConflict();
}

void Backend::resolveConflictKeepMine() {
    Draft *draft = findDraft(m_conflictDraft);
    if (!draft)
        return;
    const std::optional<QString> saved = savedText(*draft);
    if (!saved)
        return;
    // Still guarded, by the version that the user has just seen.
    draft->base = *saved;
    if (!draft->wanted)
        draft->wanted = wantedText(draft->kind, draft->field, draft->text);
    sendDraft(draft->number);
    updateConflict();
}

void Backend::reconnect() {
    m_client.reconnectNow();
}

void Backend::handleCommand(const QString &command) {
    const QString cmd = command.trimmed();
    if (cmd.isEmpty() || cmd == "show") {
        emit showWindowRequested();
    } else if (cmd == "toggle") {
        emit toggleWindowRequested();
    } else if (cmd == "new") {
        emit showWindowRequested();
        emit quickAddRequested();
    } else if (cmd.startsWith("task:")) {
        emit showWindowRequested();
        const QString taskId = cmd.mid(5).trimmed();
        if (!taskId.isEmpty())
            emit openTaskRequested(taskId);
    }
}
