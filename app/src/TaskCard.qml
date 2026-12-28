import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Rectangle {
    id: card
    objectName: "taskCard_" + (task ? (task.id || "") : "")

    required property var task
    required property var hostWindow
    property bool isBeingDragged: Boolean(task && hostWindow && hostWindow.dragTask && hostWindow.dragTask.id === task.id)

    readonly property var priorityObj: {
        if (!task || !task.priority || task.priority === "none") return null
        const _prios = backend.priorities
        return backend.priorityById(task.priority)
    }
    readonly property color priorityColor: priorityObj && priorityObj.tone
        ? backend.toneColor(priorityObj.tone, theme.light, theme.colors)
        : "transparent"
    readonly property bool isDone: Boolean(task && task.completedAt)
    readonly property bool isPaused: Boolean(task && task.pausedAt)
    readonly property bool isSelected: Boolean(task && hostWindow && hostWindow.openTaskId === task.id)
    readonly property bool isKeyboardFocused: Boolean(hostWindow && task && task.id
                                                      && hostWindow.focusedTaskId === task.id)
    readonly property bool isHighlighted: Boolean(task && task.id && backend.highlightedIds.indexOf(task.id) !== -1)
    readonly property bool isBlocked: {
        if (!task || !task.blockedBy || task.blockedBy.length === 0) return false
        const _rev = backend.revision
        return backend.openBlockersForTask(task.id).length > 0
    }
    readonly property int checkTotal: task && task.checklist ? task.checklist.length : 0
    readonly property int checkDone: {
        let n = 0
        const items = task && task.checklist ? task.checklist : []
        for (let i = 0; i < items.length; ++i)
            if (items[i].done) ++n
        return n
    }
    readonly property int commentCount: task && task.comments ? task.comments.length : 0
    readonly property int dueUrgency: task && task.dueDate ? backend.dueDateUrgency(task.dueDate) : 0

    implicitHeight: contentCol.implicitHeight + 20
    radius: Math.min(6, Math.max(2, theme.radius))
    color: isSelected
        ? Qt.tint(theme.background, Qt.rgba(theme.accent.r, theme.accent.g, theme.accent.b, 0.14))
        : (isKeyboardFocused
            ? Qt.tint(theme.background, Qt.rgba(theme.accent.r, theme.accent.g, theme.accent.b, 0.09))
            : (cardHover.hovered ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.06))
                                 : Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))))
    border.width: isKeyboardFocused ? 2 : (isHighlighted || isSelected ? 1.5 : 1)
    border.color: (isKeyboardFocused || isHighlighted || isSelected) ? theme.accent : theme.colors.selection
    opacity: isBeingDragged ? 0.35 : (isPaused ? 0.48 : (isDone ? 0.72 : 1.0))

    Behavior on border.color { ColorAnimation { duration: 150 } }

    HoverHandler { id: cardHover }

    // Drag & click handler — preventStealing ensures drags win over ListView scroll.
    MouseArea {
        id: dragArea
        anchors.fill: parent
        acceptedButtons: Qt.LeftButton | Qt.RightButton
        preventStealing: backend.connected
        property real pressX: 0
        property real pressY: 0
        property bool dragging: false

        onPressed: function(mouse) {
            if (mouse.button === Qt.RightButton) {
                card.openMenu()
                return
            }
            pressX = mouse.x
            pressY = mouse.y
            dragging = false
        }

        onPositionChanged: function(mouse) {
            if (!(mouse.buttons & Qt.LeftButton) || !backend.connected)
                return
            if (!dragging) {
                if (!card.task)
                    return
                const dx = mouse.x - pressX
                const dy = mouse.y - pressY
                if (Math.hypot(dx, dy) > 6) {
                    dragging = true
                    const pt = card.mapToItem(hostWindow.contentItem, mouse.x, mouse.y)
                    hostWindow.startDrag(card.task, card, pt.x, pt.y, pressX, pressY)
                }
            }
            if (dragging) {
                const movePt = card.mapToItem(hostWindow.contentItem, mouse.x, mouse.y)
                hostWindow.moveDrag(movePt.x, movePt.y)
            }
        }

        onReleased: function(mouse) {
            if (dragging) {
                dragging = false
                const endPt = card.mapToItem(hostWindow.contentItem, mouse.x, mouse.y)
                hostWindow.finishDrag(endPt.x, endPt.y)
            } else if (mouse.button === Qt.LeftButton && card.task) {
                hostWindow.openTask(card.task.id)
            }
        }

        onCanceled: {
            if (dragging) {
                dragging = false
                hostWindow.cancelDrag()
            }
        }
    }

    ColumnLayout {
        id: contentCol
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 10
        spacing: 6

        // Top meta row: ID, priority badge, and overflow menu button.
        RowLayout {
            Layout.fillWidth: true
            spacing: 6

            Rectangle {
                visible: Boolean(card.priorityObj && card.priorityObj.id)
                Layout.preferredWidth: 8
                Layout.preferredHeight: 8
                radius: 4
                color: card.priorityColor
            }

            SafeLabel {
                text: card.task ? (card.task.id || "") : ""
                font.pixelSize: 11
                color: theme.colors.muted
            }

            SafeLabel {
                visible: Boolean(card.priorityObj && card.priorityObj.name)
                text: card.priorityObj && card.priorityObj.name ? card.priorityObj.name : ""
                font.pixelSize: 11
                color: card.priorityColor
                elide: Text.ElideRight
                Layout.maximumWidth: 90
            }

            Item { Layout.fillWidth: true }

            Rectangle {
                visible: card.isPaused
                implicitWidth: pausedLbl.implicitWidth + 10
                implicitHeight: 18
                radius: Math.min(4, theme.radius)
                color: theme.colors.selection

                SafeLabel {
                    id: pausedLbl
                    anchors.centerIn: parent
                    text: qsTr("Paused")
                    font.pixelSize: 10
                    color: theme.colors.muted
                }
            }

            Rectangle {
                visible: card.isBlocked
                implicitWidth: blockedLbl.implicitWidth + 10
                implicitHeight: 18
                radius: Math.min(4, theme.radius)
                color: Qt.rgba(theme.colors.red.r, theme.colors.red.g, theme.colors.red.b, 0.18)

                SafeLabel {
                    id: blockedLbl
                    anchors.centerIn: parent
                    text: qsTr("Blocked")
                    font.pixelSize: 10
                    font.bold: true
                    color: theme.colors.red
                }
            }

            PauseButton {
                objectName: "pauseTask_" + (card.task ? (card.task.id || "") : "")
                compact: true
                paused: card.isPaused
                visible: !card.isDone && !(card.task && card.task.archivedAt)
                enabled: backend.connected
                opacity: cardHover.hovered || card.isPaused || card.menuOpen ? 1.0 : 0.4
                onPauseToggled: if (card.task && card.task.id) backend.toggleTaskPaused(card.task.id)
            }

            ToolButton {
                text: "⋯"
                implicitWidth: 24
                implicitHeight: 22
                padding: 0
                focusPolicy: Qt.NoFocus
                opacity: cardHover.hovered || card.menuOpen ? 1.0 : 0.4
                onClicked: card.openMenu()
            }
        }

        // Title
        SafeLabel {
            Layout.fillWidth: true
            text: card.task ? (card.task.title || "") : ""
            font.pixelSize: 13
            font.weight: Font.Medium
            font.strikeout: card.isDone
            wrapMode: Text.Wrap
            maximumLineCount: 3
            elide: Text.ElideRight
        }

        // Labels & project pills
        Flow {
            Layout.fillWidth: true
            spacing: 4
            visible: Boolean(card.task && ((card.task.project && card.task.project.name) || (card.task.labels && card.task.labels.length > 0)))

            Rectangle {
                visible: Boolean(card.task && card.task.project && card.task.project.name)
                implicitWidth: projLbl.implicitWidth + 10
                implicitHeight: 20
                radius: Math.min(4, theme.radius)
                color: Qt.rgba(theme.accent.r, theme.accent.g, theme.accent.b, 0.16)

                SafeLabel {
                    id: projLbl
                    anchors.centerIn: parent
                    text: card.task && card.task.project && card.task.project.name ? card.task.project.name : ""
                    font.pixelSize: 11
                    color: theme.accent
                }
            }

            Repeater {
                model: card.task && card.task.labels ? card.task.labels : []
                delegate: Rectangle {
                    required property string modelData
                    implicitWidth: tagLbl.implicitWidth + 10
                    implicitHeight: 20
                    radius: Math.min(4, theme.radius)
                    color: theme.colors.selection

                    SafeLabel {
                        id: tagLbl
                        anchors.centerIn: parent
                        text: "#" + modelData
                        font.pixelSize: 11
                        color: theme.foreground
                    }
                }
            }
        }

        // Bottom meta row: due date, checklist, comments, assignee
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            visible: Boolean(card.task && card.task.dueDate) || card.checkTotal > 0 || card.commentCount > 0 || Boolean(card.task && card.task.assignee && card.task.assignee.name)

            SafeLabel {
                visible: Boolean(card.task && card.task.dueDate)
                text: {
                    const _lang = translator.language
                    return card.task && card.task.dueDate ? backend.formatDueDate(card.task.dueDate) : ""
                }
                font.pixelSize: 11
                color: card.isDone ? theme.colors.muted
                     : (card.dueUrgency === 2 ? theme.colors.red
                     : (card.dueUrgency === 1 ? theme.colors.yellow : theme.colors.muted))
            }

            SafeLabel {
                visible: card.checkTotal > 0
                text: "☑ " + card.checkDone + "/" + card.checkTotal
                font.pixelSize: 11
                color: card.checkDone === card.checkTotal && card.checkTotal > 0 ? theme.colors.green : theme.colors.muted
            }

            SafeLabel {
                visible: card.commentCount > 0
                text: "💬 " + card.commentCount
                font.pixelSize: 11
                color: theme.colors.muted
            }

            Item { Layout.fillWidth: true }

            SafeLabel {
                visible: Boolean(card.task && card.task.assignee && card.task.assignee.name)
                text: card.task && card.task.assignee && card.task.assignee.name ? "@" + card.task.assignee.name : ""
                font.pixelSize: 11
                color: theme.colors.muted
                elide: Text.ElideRight
                Layout.maximumWidth: 110
            }
        }
    }

    // Built on the first click or right click: a menu per card, each with its column submenu, costs far
    // more than the card and was rebuilt with it on every board change.
    readonly property bool menuOpen: cardMenuLoader.item !== null && cardMenuLoader.item.opened

    function openMenu() {
        cardMenuLoader.active = true
        if (cardMenuLoader.item)
            cardMenuLoader.item.popup()
    }

    Loader {
        id: cardMenuLoader
        objectName: "taskCardMenuLoader"
        active: false
        sourceComponent: Component {
            Menu {
                Material.roundedScale: theme.radius

                MenuItem {
                    text: qsTr("Open details")
                    onTriggered: if (card.task) card.hostWindow.openTask(card.task.id)
                }
                MenuItem {
                    text: card.isDone ? qsTr("Reopen") : qsTr("Mark done")
                    enabled: Boolean(card.task && backend.connected && backend.canToggleDone(card.task.id))
                    onTriggered: if (card.task) backend.toggleTaskDone(card.task.id)
                }
                MenuItem {
                    visible: !card.isDone
                    height: visible ? implicitHeight : 0
                    text: card.isPaused ? qsTr("Resume") : qsTr("Save for later")
                    enabled: backend.connected
                    onTriggered: if (card.task && card.task.id) backend.toggleTaskPaused(card.task.id)
                }
                MenuSeparator {}
                MenuItem {
                    objectName: "moveTaskToTop"
                    text: qsTr("Move to top")
                    enabled: backend.connected
                    onTriggered: if (card.task) backend.moveTask(card.task.id, card.task.columnId, "top")
                }
                MenuItem {
                    text: qsTr("Move to bottom")
                    enabled: backend.connected
                    onTriggered: if (card.task) backend.moveTask(card.task.id, card.task.columnId, "bottom")
                }
                Menu {
                    id: moveColSubMenu
                    title: qsTr("Move to column")
                    enabled: backend.connected
                    Instantiator {
                        model: backend.columns
                        delegate: SafeMenuItem {
                            required property var modelData
                            text: modelData.name
                            enabled: Boolean(card.task && modelData.id !== card.task.columnId)
                            onTriggered: if (card.task) backend.moveTask(card.task.id, modelData.id, modelData.done ? "top" : "bottom")
                        }
                        onObjectAdded: (index, object) => moveColSubMenu.insertItem(index, object)
                        onObjectRemoved: (index, object) => moveColSubMenu.removeItem(object)
                    }
                }
                MenuSeparator {}
                MenuItem {
                    text: qsTr("Copy ID")
                    onTriggered: if (card.task) backend.copyToClipboard(card.task.id)
                }
                MenuItem {
                    text: qsTr("Archive")
                    enabled: backend.connected
                    onTriggered: if (card.task) backend.archiveTasks([card.task.id])
                }
            }
        }
    }
}
