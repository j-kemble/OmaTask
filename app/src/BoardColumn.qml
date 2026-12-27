import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Rectangle {
    id: colRoot

    required property var column
    required property int columnIndex
    required property var tasks
    required property var hostWindow
    property bool showMaximize: false
    property bool isMaximized: false
    property bool addingHere: false

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()
    signal requestToggleMaximize(string columnId)

    readonly property color colToneColor: backend.toneColor(column.tone || "muted", theme.light, theme.colors)
    readonly property bool overWip: column.wipLimit !== null && column.wipLimit !== undefined
                                    && Number(column.wipLimit) > 0 && tasks.length > Number(column.wipLimit)
    readonly property bool isDropTarget: hostWindow && hostWindow.dragTask && hostWindow.dropColumnId === column.id

    radius: Math.min(8, Math.max(2, theme.radius))
    color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.025))
    border.width: isDropTarget ? 1.5 : 1
    border.color: isDropTarget ? theme.accent : theme.colors.selection

    Component.onCompleted: {
        if (hostWindow)
            hostWindow.registerColumn(colRoot)
    }
    Component.onDestruction: {
        if (hostWindow)
            hostWindow.unregisterColumn(colRoot)
    }

    // Exposed for drag hit-testing and auto-scrolling in Main.qml.
    function listViewRef() { return taskList }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Column header
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: 10
            Layout.bottomMargin: 6
            spacing: 8

            Rectangle {
                Layout.preferredWidth: 10
                Layout.preferredHeight: 10
                radius: 5
                color: colRoot.colToneColor
            }

            SafeLabel {
                Layout.fillWidth: true
                text: colRoot.column.name || ""
                font.pixelSize: 14
                font.bold: true
                elide: Text.ElideRight
            }

            Rectangle {
                implicitWidth: countLbl.implicitWidth + 12
                implicitHeight: 20
                radius: Math.min(10, Math.max(4, theme.radius))
                color: colRoot.overWip
                    ? Qt.rgba(theme.colors.red.r, theme.colors.red.g, theme.colors.red.b, 0.2)
                    : theme.colors.selection

                SafeLabel {
                    id: countLbl
                    anchors.centerIn: parent
                    text: colRoot.column.wipLimit && Number(colRoot.column.wipLimit) > 0
                        ? String(colRoot.tasks.length) + "/" + String(colRoot.column.wipLimit)
                        : String(colRoot.tasks.length)
                    font.pixelSize: 11
                    font.bold: colRoot.overWip
                    color: colRoot.overWip ? theme.colors.red : theme.foreground
                }
            }

            ToolButton {
                visible: colRoot.showMaximize
                text: colRoot.isMaximized ? "⤡" : "⤢"
                implicitWidth: 26
                implicitHeight: 26
                padding: 0
                focusPolicy: Qt.NoFocus
                ToolTip.visible: hovered
                ToolTip.text: colRoot.isMaximized ? qsTr("Restore column") : qsTr("Maximize column")
                onClicked: colRoot.requestToggleMaximize(colRoot.column.id)
            }

            ToolButton {
                text: "+"
                enabled: backend.connected
                implicitWidth: 26
                implicitHeight: 26
                padding: 0
                focusPolicy: Qt.NoFocus
                ToolTip.visible: hovered
                ToolTip.text: qsTr("Add task")
                onClicked: colRoot.requestAdd(colRoot.column.id)
            }

            ToolButton {
                text: "⋯"
                implicitWidth: 26
                implicitHeight: 26
                padding: 0
                focusPolicy: Qt.NoFocus
                onClicked: colMenu.popup()
            }
        }

        // Inline quick-add bar
        Rectangle {
            visible: colRoot.addingHere
            Layout.fillWidth: true
            Layout.leftMargin: 8
            Layout.rightMargin: 8
            Layout.bottomMargin: 6
            implicitHeight: quickCol.implicitHeight + 12
            radius: Math.min(6, theme.radius)
            color: theme.background
            border.color: theme.accent
            border.width: 1

            ColumnLayout {
                id: quickCol
                anchors.fill: parent
                anchors.margins: 6
                spacing: 6

                TextField {
                    id: quickField
                    Layout.fillWidth: true
                    placeholderText: qsTr("Task title")
                    maximumLength: 300
                    onAccepted: {
                        if (text.trim() !== "") {
                            backend.createTask(text.trim(), colRoot.column.id, "", "none",
                                               hostWindow.filterProjectId, "", [], "top")
                            text = ""
                        }
                    }
                    Keys.onEscapePressed: {
                        text = ""
                        colRoot.requestCancelAdd()
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Item { Layout.fillWidth: true }
                    Button {
                        text: qsTr("Cancel")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            quickField.text = ""
                            colRoot.requestCancelAdd()
                        }
                    }
                    AccentButton {
                        text: qsTr("Add")
                        enabled: backend.connected && quickField.text.trim() !== ""
                        onClicked: {
                            backend.createTask(quickField.text.trim(), colRoot.column.id, "", "none",
                                               hostWindow.filterProjectId, "", [], "top")
                            quickField.text = ""
                            quickField.forceActiveFocus()
                        }
                    }
                }
            }

            onVisibleChanged: {
                if (visible) {
                    quickField.text = ""
                    Qt.callLater(function() { quickField.forceActiveFocus() })
                }
            }
        }

        // Task list
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            ListView {
                id: taskList
                anchors.fill: parent
                anchors.leftMargin: 8
                anchors.rightMargin: 8
                anchors.bottomMargin: 8
                clip: true
                spacing: 8
                model: colRoot.tasks
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                delegate: TaskCard {
                    required property var modelData
                    width: ListView.view.width
                    task: modelData
                    hostWindow: colRoot.hostWindow
                }

                // Insertion line during drag-and-drop
                Rectangle {
                    visible: colRoot.isDropTarget && hostWindow.dropLineY >= 0
                    x: 2
                    y: hostWindow.dropLineY - taskList.contentY
                    width: taskList.width - 4
                    height: 3
                    radius: 1.5
                    color: theme.accent
                    z: 20
                }
            }

            SafeLabel {
                anchors.centerIn: parent
                visible: colRoot.tasks.length === 0 && !colRoot.addingHere
                text: qsTr("No tasks")
                font.pixelSize: 12
                color: theme.colors.muted
            }
        }
    }

    Menu {
        id: colMenu
        Material.roundedScale: theme.radius

        MenuItem {
            text: qsTr("Edit column")
            enabled: backend.connected
            onTriggered: colRoot.requestEditColumn(colRoot.column)
        }
        MenuItem {
            text: qsTr("Move left")
            enabled: backend.connected && colRoot.columnIndex > 0
            onTriggered: backend.moveColumn(colRoot.column.id, colRoot.columnIndex - 1)
        }
        MenuItem {
            text: qsTr("Move right")
            enabled: backend.connected && colRoot.columnIndex < backend.columns.length - 1
            onTriggered: backend.moveColumn(colRoot.column.id, colRoot.columnIndex + 1)
        }
        MenuSeparator {}
        MenuItem {
            text: qsTr("New column")
            enabled: backend.connected && backend.columns.length < 12
            onTriggered: colRoot.requestCreateColumn()
        }
    }
}
