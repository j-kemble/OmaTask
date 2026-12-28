#include "taskrowmodel.h"

#include <algorithm>
#include <utility>

bool TaskRowModel::Row::operator==(const Row &other) const {
    return hasRight == other.hasRight && leftIndex == other.leftIndex && rightIndex == other.rightIndex
        && left == other.left && right == other.right;
}

TaskRowModel::TaskRowModel(QObject *parent) : QAbstractListModel(parent) {}

int TaskRowModel::rowCount(const QModelIndex &parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant TaskRowModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_rows.size())
        return {};
    const Row &row = m_rows.at(index.row());
    switch (role) {
    case LeftTaskRole:
        return row.left;
    case RightTaskRole:
        return row.hasRight ? QVariant(row.right) : QVariant(QVariantMap{});
    case HasRightTaskRole:
        return row.hasRight;
    case LeftIndexRole:
        return row.leftIndex;
    case RightIndexRole:
        return row.hasRight ? row.rightIndex : -1;
    default:
        return {};
    }
}

QHash<int, QByteArray> TaskRowModel::roleNames() const {
    return {
        {LeftTaskRole, "leftTask"},
        {RightTaskRole, "rightTask"},
        {HasRightTaskRole, "hasRightTask"},
        {LeftIndexRole, "leftIndex"},
        {RightIndexRole, "rightIndex"},
    };
}

void TaskRowModel::classBegin() {
    m_constructing = true;
}

void TaskRowModel::componentComplete() {
    m_constructing = false;
    if (m_active)
        sync();
    else
        m_dirty = true;
}

void TaskRowModel::setBackend(Backend *backend) {
    if (m_backend == backend)
        return;
    if (m_backend)
        disconnect(m_backend, nullptr, this, nullptr);
    m_backend = backend;
    if (m_backend) {
        connect(m_backend, &Backend::boardChanged, this, &TaskRowModel::onBoardChanged);
        connect(m_backend, &QObject::destroyed, this, &TaskRowModel::onBackendDestroyed);
    }
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit backendChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setColumnId(const QString &columnId) {
    if (m_columnId == columnId)
        return;
    m_columnId = columnId;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setSearchQuery(const QString &searchQuery) {
    if (m_searchQuery == searchQuery)
        return;
    m_searchQuery = searchQuery;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setFilterProjectId(const QString &filterProjectId) {
    if (m_filterProjectId == filterProjectId)
        return;
    m_filterProjectId = filterProjectId;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setFilterAssignee(const QString &filterAssignee) {
    if (m_filterAssignee == filterAssignee)
        return;
    m_filterAssignee = filterAssignee;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setFilterPriorities(const QStringList &filterPriorities) {
    if (m_filterPriorities == filterPriorities)
        return;
    m_filterPriorities = filterPriorities;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setFilterLabels(const QStringList &filterLabels) {
    if (m_filterLabels == filterLabels)
        return;
    m_filterLabels = filterLabels;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit filterChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setColumnsPerRow(int columnsPerRow) {
    const int clamped = std::clamp(columnsPerRow, 1, 2);
    if (m_columnsPerRow == clamped)
        return;
    m_columnsPerRow = clamped;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit columnsPerRowChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::setActive(bool active) {
    if (m_active == active)
        return;
    m_active = active;
    emit activeChanged();
    if (m_constructing)
        return;
    if (m_active && m_dirty)
        sync();
}

void TaskRowModel::onBoardChanged() {
    if (m_constructing)
        return;
    if (!m_active) {
        m_dirty = true;
        return;
    }
    sync();
}

void TaskRowModel::onBackendDestroyed() {
    if (m_backend)
        disconnect(m_backend, nullptr, this, nullptr);
    m_backend = nullptr;
    if (!m_constructing && !m_active)
        m_dirty = true;
    emit backendChanged();
    if (m_constructing || !m_active)
        return;
    sync();
}

void TaskRowModel::sync() {
    m_dirty = false;

    QVariantList newTasks;
    if (m_backend && !m_columnId.isEmpty()) {
        newTasks = m_backend->tasksForColumn(m_columnId, m_searchQuery, m_filterProjectId, m_filterAssignee,
                                             m_filterPriorities, m_filterLabels);
    }

    const int taskTotal = static_cast<int>(newTasks.size());
    QList<Row> newRows;
    newRows.reserve((taskTotal + m_columnsPerRow - 1) / m_columnsPerRow);
    for (int i = 0; i < taskTotal; i += m_columnsPerRow) {
        Row row;
        row.left = newTasks.at(i).toMap();
        row.leftIndex = i;
        if (m_columnsPerRow == 2 && i + 1 < taskTotal) {
            row.right = newTasks.at(i + 1).toMap();
            row.hasRight = true;
            row.rightIndex = i + 1;
        }
        newRows.append(std::move(row));
    }

    const bool tasksChangedNow = (newTasks != m_tasks);
    if (!tasksChangedNow && newRows == m_rows)
        return;

    const bool countChanged = (newTasks.size() != m_tasks.size());
    m_tasks = std::move(newTasks);

    const int oldCount = static_cast<int>(m_rows.size());
    const int newCount = static_cast<int>(newRows.size());
    const int common = std::min(oldCount, newCount);

    struct DirtyRange {
        int start;
        int end;
    };
    QList<DirtyRange> dirtyRanges;
    for (int i = 0; i < common; ++i) {
        if (!(m_rows.at(i) == newRows.at(i))) {
            if (!dirtyRanges.isEmpty() && dirtyRanges.last().end == i - 1)
                dirtyRanges.last().end = i;
            else
                dirtyRanges.append({i, i});
            m_rows[i] = newRows.at(i);
        }
    }

    for (const DirtyRange &range : std::as_const(dirtyRanges))
        emit dataChanged(index(range.start, 0), index(range.end, 0));

    if (newCount > oldCount) {
        beginInsertRows(QModelIndex(), oldCount, newCount - 1);
        m_rows.reserve(newCount);
        for (int i = oldCount; i < newCount; ++i)
            m_rows.append(newRows.at(i));
        endInsertRows();
    } else if (newCount < oldCount) {
        beginRemoveRows(QModelIndex(), newCount, oldCount - 1);
        m_rows.resize(newCount);
        endRemoveRows();
    }

    if (countChanged)
        emit taskCountChanged();
    if (tasksChangedNow)
        emit tasksChanged();
}
