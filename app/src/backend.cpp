#include "backend.h"

#include <QJSValue>
#include <QClipboard>
#include <QDate>
#include <QDateTime>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonValue>
#include <QLocale>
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

} // namespace

Backend::Backend(QObject *parent) : QObject(parent) {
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
    if (!incomingSession.isEmpty()) {
        m_sessionId = incomingSession;
        m_sessionLoadedRevision = session.value("loadedRevision").toInt(0);
    }
    m_notice = board.value("notice").isNull() ? QString() : board.value("notice").toString();

    m_columns = board.value("columns").toArray().toVariantList();
    m_tasks = board.value("tasks").toArray().toVariantList();
    m_serverTasks = m_tasks;
    m_priorities = board.value("priorities").toArray().toVariantList();
    m_projects = board.value("projects").toArray().toVariantList();
    m_notes = board.value("notes").toArray().toVariantList();
    m_loaded = true;

    recomputeDerived();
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
    int archived = 0;
    QSet<QString> labelSet;
    QHash<QString, QVariantMap> actorMap;

    const QVariantMap userActor{{"kind", "user"}, {"name", tr("You")}};
    actorMap.insert("user", userActor);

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
        if (isArchived)
            ++archived;
        else if (!isDone)
            ++open;

        for (const QVariant &lv : task.value("labels").toList())
            if (const QString s = lv.toString(); !s.isEmpty())
                labelSet.insert(s);

        collectActor(task.value("assignee").toMap());
        collectActor(task.value("createdBy").toMap());
        for (const QVariant &cv : task.value("comments").toList())
            collectActor(cv.toMap().value("author").toMap());
    }

    m_openCount = open;
    m_archivedCount = archived;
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

bool Backend::taskMatchesFilters(const QVariantMap &task, const QString &query, const QString &projectId,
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
    const QString needle = query.trimmed().toLower();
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
    for (const QVariant &tv : m_tasks) {
        const QVariantMap task = tv.toMap();
        if (!task.value("archivedAt").isNull() && !task.value("archivedAt").toString().isEmpty())
            continue;
        if (task.value("columnId").toString() != target)
            continue;
        if (taskMatchesFilters(task, query, projectId, assigneeKey, priorityIds, labels))
            result << task;
    }
    return result;
}

QVariantList Backend::archivedTasks(const QString &query, const QString &projectId,
                                    const QString &assigneeKey, const QStringList &priorityIds,
                                    const QStringList &labels) const {
    QVariantList result;
    for (const QVariant &tv : m_tasks) {
        const QVariantMap task = tv.toMap();
        if (task.value("archivedAt").isNull() || task.value("archivedAt").toString().isEmpty())
            continue;
        if (taskMatchesFilters(task, query, projectId, assigneeKey, priorityIds, labels))
            result << task;
    }
    return result;
}

QVariantMap Backend::taskById(const QString &taskId) const {
    for (const QVariant &tv : m_tasks) {
        const QVariantMap task = tv.toMap();
        if (task.value("id").toString() == taskId)
            return task;
    }
    return {};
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

bool Backend::isHighlighted(const QString &id) const {
    return m_highlightedIds.contains(id);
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
        showToast(tr("Copied %1").arg(text), false);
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
        showToast(tr("The Task View service is not running."), true);
        if (onDone)
            onDone(false, {}, "disconnected", tr("The Task View service is not running."));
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

void Backend::createTask(const QString &title, const QString &columnId, const QString &description,
                         const QString &priority, const QString &projectId, const QString &dueDate,
                         const QStringList &labels, const QVariant &placement) {
    const QString clean = title.trimmed();
    if (clean.isEmpty())
        return;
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

    applyOp(op, {}, [this](bool ok, const QJsonObject &res, const QString &, const QString &) {
        if (ok) {
            const QJsonArray ids = res.value("taskIds").toArray();
            if (!ids.isEmpty())
                emit taskCreated(ids.first().toString());
        }
    });
}

void Backend::updateTaskFields(const QString &taskId, const QVariantMap &fields, const QVariantMap &expect) {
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
    QJsonObject op{{"type", "task.update"}, {"taskId", taskId}, {"fields", jsonFields}};
    if (!expect.isEmpty())
        op.insert("expect", QJsonObject::fromVariantMap(expect));

    applyOp(op, {taskId},
            [this, taskId, fields, expect](bool ok, const QJsonObject &, const QString &code,
                                           const QString &msg) {
                if (!ok && code == "refused" && !expect.isEmpty()) {
                    const QString field = expect.keys().first();
                    const QVariantMap latest = taskById(taskId);
                    m_conflict = QVariantMap{{"kind", "task"},
                                             {"id", taskId},
                                             {"field", field},
                                             {"localValue", fields.value(field).toString()},
                                             {"remoteValue", latest.value(field).toString()},
                                             {"message", msg}};
                    emit conflictChanged();
                }
            });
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
        applyOp(QJsonObject{{"type", "task.delete"}, {"taskIds", QJsonArray::fromStringList(taskIds)}},
                taskIds);
}

void Backend::addComment(const QString &taskId, const QString &body) {
    const QString trimmed = body.trimmed();
    if (taskId.isEmpty() || trimmed.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "comment.add"}, {"taskId", taskId}, {"body", trimmed}}, {taskId});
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
    applyOp(op);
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

void Backend::updateNote(const QString &noteId, const QVariant &title, const QVariant &body,
                         const QVariantMap &expect) {
    if (noteId.isEmpty())
        return;
    QJsonObject op{{"type", "note.update"}, {"noteId", noteId}};
    if (title.isValid() && !title.isNull())
        op.insert("title", title.toString());
    if (body.isValid() && !body.isNull())
        op.insert("body", body.toString());
    if (!expect.isEmpty())
        op.insert("expect", QJsonObject::fromVariantMap(expect));

    applyOp(op, {noteId},
            [this, noteId, title, body, expect](bool ok, const QJsonObject &, const QString &code,
                                                const QString &msg) {
                if (!ok && code == "refused" && !expect.isEmpty()) {
                    const QString field = expect.keys().first();
                    const QVariantMap latest = noteById(noteId);
                    const QString localVal = field == "title" ? title.toString() : body.toString();
                    m_conflict = QVariantMap{{"kind", "note"},
                                             {"id", noteId},
                                             {"field", field},
                                             {"localValue", localVal},
                                             {"remoteValue", latest.value(field).toString()},
                                             {"message", msg}};
                    emit conflictChanged();
                }
            });
}

void Backend::deleteNote(const QString &noteId) {
    if (noteId.isEmpty())
        return;
    applyOp(QJsonObject{{"type", "note.delete"}, {"noteId", noteId}}, {noteId});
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
    if (m_conflict.isEmpty())
        return;
    m_conflict.clear();
    emit conflictChanged();
}

void Backend::resolveConflictKeepMine() {
    if (m_conflict.isEmpty())
        return;
    const QVariantMap c = m_conflict;
    clearConflict();
    const QString kind = c.value("kind").toString();
    const QString id = c.value("id").toString();
    const QString field = c.value("field").toString();
    const QString localVal = c.value("localValue").toString();
    if (kind == "task") {
        updateTaskFields(id, QVariantMap{{field, localVal}}, {});
    } else if (kind == "note") {
        if (field == "title")
            updateNote(id, localVal, QVariant(), {});
        else
            updateNote(id, QVariant(), localVal, {});
    }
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
