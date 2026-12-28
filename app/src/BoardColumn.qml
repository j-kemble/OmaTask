import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts
import OmaTask 1.0

Rectangle {
    id: colRoot
    objectName: "boardColumn_" + column.id

    required property var column
    required property int columnIndex
    required property var hostWindow
    property bool showMaximize: false
    property bool isMaximized: false
    property bool addingHere: false
    property bool multiColumn: false
    property bool modelActive: true
    property bool isFocusedWindow: false

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()
    signal requestToggleMaximize(string columnId)
    signal requestFocus(string columnId)

    // Avoid self-shadowing `backend: backend` inside TaskRowModel.
    readonly property var _backend: backend
    readonly property int taskColumns: multiColumn && taskArea.width >= 448 ? 2 : 1
    readonly property int taskCount: rowModel.taskCount
    readonly property var tasks: rowModel.tasks
    readonly property color colToneColor: backend.toneColor(column.tone || "muted", theme.light, theme.colors)
    readonly property bool overWip: column.wipLimit !== null && column.wipLimit !== undefined
                                    && Number(column.wipLimit) > 0 && taskCount > Number(column.wipLimit)
    readonly property bool isDropTarget: hostWindow && hostWindow.dragTask && hostWindow.dropColumnId === column.id

    radius: Math.min(8, Math.max(2, theme.radius))
    color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.025))
    border.width: isDropTarget || isFocusedWindow ? 2 : 1
    border.color: isDropTarget || isFocusedWindow ? theme.accent : theme.colors.selection

    PointHandler {
        acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad | PointerDevice.TouchScreen
        onActiveChanged: {
            if (active)
                colRoot.requestFocus(colRoot.column.id)
        }
    }

    TaskRowModel {
        id: rowModel
        backend: colRoot._backend
        columnId: colRoot.column.id
        searchQuery: colRoot.hostWindow ? colRoot.hostWindow.searchQuery : ""
        filterProjectId: colRoot.hostWindow ? colRoot.hostWindow.filterProjectId : ""
        filterAssignee: colRoot.hostWindow ? colRoot.hostWindow.filterAssignee : ""
        filterPriorities: colRoot.hostWindow ? colRoot.hostWindow.filterPriorities : []
        filterLabels: colRoot.hostWindow ? colRoot.hostWindow.filterLabels : []
        columnsPerRow: colRoot.taskColumns
        active: colRoot.modelActive
    }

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

    function scrollTaskIntoView(taskIndex) {
        if (taskIndex < 0 || taskIndex >= colRoot.taskCount)
            return
        const rowIdx = Math.floor(taskIndex / colRoot.taskColumns)
        if (rowIdx >= 0 && rowIdx < taskList.count)
            taskList.positionViewAtIndex(rowIdx, ListView.Contain)
    }

    function dropTargetAt(wx, wy, draggedId) {
        const fullW = Math.max(0, taskList.width - 4)
        if (!hostWindow || !hostWindow.contentItem)
            return { placement: "bottom", lineX: 2, lineY: 2, lineWidth: fullW }

        const listPt = hostWindow.contentItem.mapToItem(taskList, wx, wy)
        const contentYPos = listPt.y + taskList.contentY

        if (colRoot.taskColumns === 1) {
            let lastVisibleId = ""
            let lastBottom = 2
            for (let r = 0; r < taskList.count; ++r) {
                const rowItem = taskList.itemAtIndex(r)
                if (!rowItem)
                    continue
                const t = rowItem.leftTask
                if (!t || t.id === draggedId)
                    continue
                if (contentYPos < rowItem.y + rowItem.height / 2) {
                    return {
                        placement: { beforeId: t.id },
                        lineX: 2,
                        lineY: Math.max(2, rowItem.y - 5),
                        lineWidth: fullW
                    }
                }
                lastVisibleId = t.id
                lastBottom = rowItem.y + rowItem.height + 3
            }
            if (lastVisibleId !== "") {
                return {
                    placement: { afterId: lastVisibleId },
                    lineX: 2,
                    lineY: lastBottom,
                    lineWidth: fullW
                }
            }
            return { placement: "bottom", lineX: 2, lineY: 2, lineWidth: fullW }
        }

        const colW = Math.floor((taskList.width - 8) / 2)
        const targetSubCol = listPt.x >= (colW + 4) ? 1 : 0
        const lineX = targetSubCol === 0 ? 2 : (colW + 10)
        const lineW = Math.max(0, (targetSubCol === 0 ? colW : (taskList.width - colW - 8)) - 4)
        const tasks = colRoot.tasks

        let lastInColId = ""
        let lastInColBottom = 2
        for (let r = 0; r < taskList.count; ++r) {
            const rowItem = taskList.itemAtIndex(r)
            if (!rowItem)
                continue
            const t = tasks[r * 2 + targetSubCol]
            if (!t) {
                if (targetSubCol === 1 && (lastInColId === "" || contentYPos >= rowItem.y)) {
                    const leftT = tasks[r * 2]
                    if (leftT && leftT.id !== draggedId) {
                        return {
                            placement: { afterId: leftT.id },
                            lineX: lineX,
                            lineY: Math.max(2, rowItem.y - 5),
                            lineWidth: lineW
                        }
                    }
                }
                continue
            }
            if (t.id === draggedId)
                continue
            if (contentYPos < rowItem.y + rowItem.height / 2) {
                return {
                    placement: { beforeId: t.id },
                    lineX: lineX,
                    lineY: Math.max(2, rowItem.y - 5),
                    lineWidth: lineW
                }
            }
            lastInColId = t.id
            lastInColBottom = rowItem.y + rowItem.height + 3
        }
        if (lastInColId !== "") {
            return {
                placement: { afterId: lastInColId },
                lineX: lineX,
                lineY: lastInColBottom,
                lineWidth: lineW
            }
        }
        return { placement: "bottom", lineX: lineX, lineY: 2, lineWidth: lineW }
    }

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
                        ? String(colRoot.taskCount) + "/" + String(colRoot.column.wipLimit)
                        : String(colRoot.taskCount)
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
                objectName: "columnMenuButton_" + colRoot.column.id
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
                    objectName: "inlineAdd_" + colRoot.column.id
                    placeholderText: qsTr("Task title")
                    maximumLength: 300
                    // Kept by the window: a new board can replace this column.
                    text: hostWindow.addingText
                    onTextChanged: hostWindow.addingText = text
                    onAccepted: hostWindow.submitAdding(colRoot.column.id)
                    Keys.onEscapePressed: colRoot.requestCancelAdd()
                }

                SafeLabel {
                    visible: hostWindow.addingError !== ""
                    Layout.fillWidth: true
                    text: qsTr("Not saved: %1").arg(hostWindow.addingError)
                    color: theme.colors.red
                    font.pixelSize: 11
                    wrapMode: Text.Wrap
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
                        onClicked: colRoot.requestCancelAdd()
                    }
                    AccentButton {
                        text: qsTr("Add")
                        enabled: backend.connected && !hostWindow.adding && quickField.text.trim() !== ""
                        onClicked: {
                            hostWindow.submitAdding(colRoot.column.id)
                            quickField.forceActiveFocus()
                        }
                    }
                }
            }

            onVisibleChanged: {
                if (visible)
                    Qt.callLater(function() { if (quickField) quickField.forceActiveFocus() })
            }
        }

        // Task list
        Item {
            id: taskArea
            Layout.fillWidth: true
            Layout.fillHeight: true

            Component {
                id: rightCardComp
                TaskCard {
                    readonly property var _loader: parent
                    task: (_loader && _loader.boundTask) ? _loader.boundTask : ({ id: "" })
                    hostWindow: colRoot.hostWindow
                }
            }

            ListView {
                id: taskList
                anchors.fill: parent
                anchors.leftMargin: 8
                anchors.rightMargin: 8
                anchors.bottomMargin: 8
                clip: true
                spacing: 8
                model: rowModel
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                delegate: Item {
                    id: rowDelegate
                    required property var leftTask
                    required property var rightTask
                    required property bool hasRightTask
                    width: ListView.view ? ListView.view.width : 0
                    readonly property real cardWidth: colRoot.taskColumns === 2 ? Math.floor((width - 8) / 2) : width
                    implicitHeight: Math.max(leftCard.implicitHeight, rightCardLoader.item ? rightCardLoader.item.implicitHeight : 0)
                    height: implicitHeight

                    TaskCard {
                        id: leftCard
                        x: 0
                        y: 0
                        width: rowDelegate.cardWidth
                        height: rowDelegate.height
                        task: rowDelegate.leftTask ? rowDelegate.leftTask : ({ id: "" })
                        hostWindow: colRoot.hostWindow
                    }

                    Loader {
                        id: rightCardLoader
                        active: rowDelegate.hasRightTask
                        visible: active
                        x: rowDelegate.cardWidth + 8
                        y: 0
                        width: Math.max(0, rowDelegate.width - x)
                        height: rowDelegate.height
                        property var boundTask: rowDelegate.rightTask
                        sourceComponent: rightCardComp
                    }
                }

                // Insertion line during drag-and-drop
                Rectangle {
                    visible: colRoot.isDropTarget && colRoot.hostWindow && colRoot.hostWindow.dropLineY >= 0
                    x: colRoot.hostWindow ? colRoot.hostWindow.dropLineX : 2
                    y: (colRoot.hostWindow ? colRoot.hostWindow.dropLineY : -1) - taskList.contentY
                    width: (colRoot.hostWindow && colRoot.hostWindow.dropLineWidth > 0)
                        ? colRoot.hostWindow.dropLineWidth
                        : Math.max(0, taskList.width - 4)
                    height: 3
                    radius: 1.5
                    color: theme.accent
                    z: 20
                }
            }

            SafeLabel {
                anchors.centerIn: parent
                visible: colRoot.taskCount === 0 && !colRoot.addingHere
                text: qsTr("No tasks")
                font.pixelSize: 12
                color: theme.colors.muted
            }
        }
    }

    Menu {
        id: colMenu
        objectName: "columnMenu_" + colRoot.column.id
        Material.roundedScale: theme.radius

        readonly property var pauseCounts: {
            if (!colMenu.visible || colRoot.column.done)
                return ({ active: 0, paused: 0 })
            const _rev = backend.revision
            return backend.columnPauseCounts(colRoot.column.id)
        }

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
        MenuSeparator {
            visible: !colRoot.column.done
            height: visible ? implicitHeight : 0
        }
        MenuItem {
            objectName: "columnPauseAll_" + colRoot.column.id
            visible: !colRoot.column.done
            height: visible ? implicitHeight : 0
            text: qsTr("Save all for later")
            enabled: backend.connected && colMenu.pauseCounts.active > 0
            onTriggered: backend.setColumnPaused(colRoot.column.id, true)
        }
        MenuItem {
            objectName: "columnResumeAll_" + colRoot.column.id
            visible: !colRoot.column.done && colMenu.pauseCounts.paused > 0
            height: visible ? implicitHeight : 0
            text: qsTr("Resume all")
            enabled: backend.connected
            onTriggered: backend.setColumnPaused(colRoot.column.id, false)
        }
        MenuSeparator {}
        MenuItem {
            text: qsTr("New column")
            enabled: backend.connected && backend.columns.length < 12
            onTriggered: colRoot.requestCreateColumn()
        }
    }
}
