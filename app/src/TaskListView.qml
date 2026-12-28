import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Item {
    id: listRoot

    required property var hostWindow
    property string addingColumnId: ""

    signal requestAdd(string columnId)
    signal requestCancelAdd()

    Flickable {
        anchors.fill: parent
        anchors.margins: 16
        contentWidth: width
        contentHeight: groupsCol.implicitHeight + 24
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        ColumnLayout {
            id: groupsCol
            width: parent.width
            spacing: 16

            Repeater {
                model: backend.columns
                delegate: ColumnLayout {
                    id: group
                    required property var modelData
                    readonly property var colTasks: {
                        const _rev = backend.revision
                        return backend.tasksForColumn(
                            modelData.id,
                            hostWindow.searchQuery,
                            hostWindow.filterProjectId,
                            hostWindow.filterAssignee,
                            hostWindow.filterPriorities,
                            hostWindow.filterLabels
                        )
                    }
                    readonly property color colTone: backend.toneColor(modelData.tone || "muted", theme.light, theme.colors)
                    Layout.fillWidth: true
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Rectangle {
                            Layout.preferredWidth: 10
                            Layout.preferredHeight: 10
                            radius: 5
                            color: group.colTone
                        }

                        SafeLabel {
                            text: group.modelData.name
                            font.pixelSize: 14
                            font.bold: true
                        }

                        SafeLabel {
                            text: String(group.colTasks.length)
                            font.pixelSize: 12
                            color: theme.colors.muted
                        }

                        Item { Layout.fillWidth: true }

                        ToolButton {
                            text: "+"
                            enabled: backend.connected
                            implicitWidth: 26
                            implicitHeight: 26
                            padding: 0
                            focusPolicy: Qt.NoFocus
                            onClicked: listRoot.requestAdd(group.modelData.id)
                        }
                    }

                    RowLayout {
                        visible: listRoot.addingColumnId === group.modelData.id
                        Layout.fillWidth: true
                        spacing: 8

                        TextField {
                            id: inlineInput
                            Layout.fillWidth: true
                            // Without the column's name: a placeholder can take its text for HTML.
                            placeholderText: qsTr("Task title")
                            maximumLength: 300
                            text: hostWindow.addingText
                            onTextChanged: hostWindow.addingText = text
                            onAccepted: hostWindow.submitAdding(group.modelData.id)
                            Keys.onEscapePressed: listRoot.requestCancelAdd()
                        }
                        AccentButton {
                            text: qsTr("Add")
                            enabled: backend.connected && !hostWindow.adding && inlineInput.text.trim() !== ""
                            onClicked: hostWindow.submitAdding(group.modelData.id)
                        }
                        onVisibleChanged: {
                            if (visible)
                                Qt.callLater(function() { if (inlineInput) inlineInput.forceActiveFocus() })
                        }
                    }

                    SafeLabel {
                        visible: listRoot.addingColumnId === group.modelData.id && hostWindow.addingError !== ""
                        Layout.fillWidth: true
                        text: qsTr("Not saved: %1").arg(hostWindow.addingError)
                        color: theme.colors.red
                        font.pixelSize: 11
                        wrapMode: Text.Wrap
                    }

                    Repeater {
                        model: group.colTasks
                        delegate: Rectangle {
                            id: rowRect
                            required property var modelData
                            readonly property var pObj: backend.priorityById(modelData.priority || "")
                            readonly property bool isDone: Boolean(modelData.completedAt)
                            readonly property bool isPaused: Boolean(modelData && modelData.pausedAt)
                            readonly property bool isSelected: hostWindow.openTaskId === modelData.id
                            Layout.fillWidth: true
                            implicitHeight: 40
                            opacity: isPaused ? 0.48 : 1.0
                            radius: Math.min(6, theme.radius)
                            color: isSelected
                                ? Qt.tint(theme.background, Qt.rgba(theme.accent.r, theme.accent.g, theme.accent.b, 0.14))
                                : (rowHover.hovered ? theme.colors.selection : Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.025)))
                            border.width: 1
                            border.color: isSelected ? theme.accent : theme.colors.selection

                            HoverHandler { id: rowHover }

                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: hostWindow.openTask(rowRect.modelData.id)
                            }

                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 8
                                anchors.rightMargin: 10
                                spacing: 8

                                CheckBox {
                                    checked: rowRect.isDone
                                    enabled: backend.connected && backend.canToggleDone(rowRect.modelData.id)
                                    focusPolicy: Qt.NoFocus
                                    onClicked: backend.toggleTaskDone(rowRect.modelData.id)
                                }

                                Rectangle {
                                    visible: Boolean(rowRect.pObj && rowRect.pObj.id)
                                    Layout.preferredWidth: 8
                                    Layout.preferredHeight: 8
                                    radius: 4
                                    color: rowRect.pObj && rowRect.pObj.tone
                                        ? backend.toneColor(rowRect.pObj.tone, theme.light, theme.colors)
                                        : "transparent"
                                }

                                SafeLabel {
                                    text: rowRect.modelData.id || ""
                                    font.pixelSize: 12
                                    color: theme.colors.muted
                                }

                                SafeLabel {
                                    Layout.fillWidth: true
                                    text: rowRect.modelData.title || ""
                                    font.pixelSize: 13
                                    font.strikeout: rowRect.isDone
                                    elide: Text.ElideRight
                                }

                                SafeLabel {
                                    visible: Boolean(rowRect.modelData.project && rowRect.modelData.project.name)
                                    text: rowRect.modelData.project && rowRect.modelData.project.name ? rowRect.modelData.project.name : ""
                                    font.pixelSize: 11
                                    color: theme.accent
                                }

                                SafeLabel {
                                    visible: Boolean(rowRect.modelData.dueDate)
                                    text: {
                                        const _lang = translator.language
                                        return rowRect.modelData.dueDate ? backend.formatDueDate(rowRect.modelData.dueDate) : ""
                                    }
                                    font.pixelSize: 11
                                    color: theme.colors.muted
                                }

                                SafeLabel {
                                    visible: Boolean(rowRect.modelData.assignee && rowRect.modelData.assignee.name)
                                    text: rowRect.modelData.assignee && rowRect.modelData.assignee.name ? "@" + rowRect.modelData.assignee.name : ""
                                    font.pixelSize: 11
                                    color: theme.colors.muted
                                }

                                SafeLabel {
                                    visible: rowRect.isPaused
                                    text: qsTr("Paused")
                                    font.pixelSize: 11
                                    color: theme.colors.muted
                                }

                                PauseButton {
                                    compact: true
                                    paused: rowRect.isPaused
                                    visible: !rowRect.isDone
                                    enabled: backend.connected
                                    onPauseToggled: backend.toggleTaskPaused(rowRect.modelData.id)
                                }
                            }
                        }
                    }

                    SafeLabel {
                        visible: group.colTasks.length === 0
                        text: qsTr("No tasks")
                        font.pixelSize: 12
                        color: theme.colors.muted
                        Layout.leftMargin: 18
                    }
                }
            }
        }
    }
}
