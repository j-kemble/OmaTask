import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Rectangle {
    id: detailRoot

    required property var task
    required property var hostWindow

    readonly property var colObj: {
        const _rev = backend.revision
        return backend.columnById(task.columnId || "")
    }
    readonly property var prioObj: {
        const _rev = backend.revision
        return backend.priorityById(task.priority || "")
    }
    readonly property bool isDone: Boolean(task.completedAt)
    readonly property bool isArchived: Boolean(task.archivedAt)
    readonly property var openBlockers: {
        const _rev = backend.revision
        return backend.openBlockersForTask(task.id || "")
    }
    readonly property var blocksList: {
        const _rev = backend.revision
        return backend.blocksForTask(task.id || "")
    }

    property bool editingTitle: false
    property string titleBase: ""
    property bool editingDesc: false
    property string descBase: ""
    property bool showActivity: false
    property bool confirmingDelete: false

    color: theme.background
    border.width: 0

    // Left divider line
    Rectangle {
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        width: 1
        color: theme.colors.selection
    }

    onTaskChanged: {
        // Reset confirmation if user switches to a different task.
        if (task && task.id !== lastTaskId) {
            lastTaskId = task.id
            editingTitle = false
            editingDesc = false
            confirmingDelete = false
        }
    }
    property string lastTaskId: ""

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: 1
        spacing: 0

        // Header bar
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: 10
            spacing: 8

            Button {
                text: detailRoot.task.id || ""
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: backend.copyToClipboard(detailRoot.task.id)
            }

            Item { Layout.fillWidth: true }

            Button {
                visible: !detailRoot.isArchived
                text: detailRoot.isDone ? qsTr("Reopen") : qsTr("Mark done")
                enabled: backend.connected && backend.canToggleDone(detailRoot.task.id)
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: backend.toggleTaskDone(detailRoot.task.id)
            }

            SafeLabel {
                visible: detailRoot.isArchived
                text: qsTr("Archived")
                color: theme.colors.muted
                font.pixelSize: 12
            }

            ToolButton {
                text: "✕"
                implicitWidth: 30
                implicitHeight: 30
                focusPolicy: Qt.NoFocus
                onClicked: hostWindow.closeTask()
            }
        }

        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            contentWidth: width
            contentHeight: bodyCol.implicitHeight + 32
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

            ColumnLayout {
                id: bodyCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 16
                spacing: 16

                // Editable title
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    SafeLabel {
                        visible: !detailRoot.editingTitle
                        Layout.fillWidth: true
                        text: detailRoot.task.title || ""
                        font.pixelSize: 18
                        font.bold: true
                        wrapMode: Text.Wrap

                        MouseArea {
                            anchors.fill: parent
                            enabled: backend.connected
                            cursorShape: Qt.IBeamCursor
                            onClicked: {
                                detailRoot.titleBase = detailRoot.task.title || ""
                                titleEditor.text = detailRoot.titleBase
                                detailRoot.editingTitle = true
                                Qt.callLater(function() { titleEditor.forceActiveFocus() })
                            }
                        }
                    }

                    RowLayout {
                        visible: detailRoot.editingTitle
                        Layout.fillWidth: true
                        spacing: 6

                        TextField {
                            id: titleEditor
                            Layout.fillWidth: true
                            maximumLength: 300
                            onAccepted: saveTitleBtn.clicked()
                            Keys.onEscapePressed: detailRoot.editingTitle = false
                        }
                        AccentButton {
                            id: saveTitleBtn
                            text: qsTr("Save")
                            enabled: backend.connected && titleEditor.text.trim() !== ""
                            onClicked: {
                                var next = titleEditor.text.trim()
                                detailRoot.editingTitle = false
                                if (next !== detailRoot.titleBase) {
                                    backend.updateTaskFields(detailRoot.task.id, { title: next },
                                                             { title: detailRoot.titleBase })
                                }
                            }
                        }
                    }
                }

                // Properties grid
                GridLayout {
                    Layout.fillWidth: true
                    columns: 2
                    rowSpacing: 8
                    columnSpacing: 12

                    // Status / Column
                    SafeLabel { text: qsTr("Status"); color: theme.colors.muted; font.pixelSize: 12 }
                    Button {
                        Layout.fillWidth: true
                        flat: true
                        enabled: backend.connected && !detailRoot.isArchived
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        text: detailRoot.colObj && detailRoot.colObj.name ? detailRoot.colObj.name : (detailRoot.task.columnId || "")
                        onClicked: statusMenu.popup()

                        Menu {
                            id: statusMenu
                            Material.roundedScale: theme.radius
                            Instantiator {
                                model: backend.columns
                                delegate: MenuItem {
                                    required property var modelData
                                    text: modelData.name
                                    checkable: true
                                    checked: modelData.id === detailRoot.task.columnId
                                    onTriggered: backend.moveTask(detailRoot.task.id, modelData.id, modelData.done ? "top" : "bottom")
                                }
                                onObjectAdded: (index, object) => statusMenu.insertItem(index, object)
                                onObjectRemoved: (index, object) => statusMenu.removeItem(object)
                            }
                        }
                    }

                    // Priority
                    SafeLabel { text: qsTr("Priority"); color: theme.colors.muted; font.pixelSize: 12 }
                    Button {
                        Layout.fillWidth: true
                        flat: true
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        text: detailRoot.prioObj && detailRoot.prioObj.name ? detailRoot.prioObj.name : qsTr("No priority")
                        onClicked: prioMenu.popup()

                        Menu {
                            id: prioMenu
                            Material.roundedScale: theme.radius
                            Instantiator {
                                model: backend.priorities
                                delegate: MenuItem {
                                    required property var modelData
                                    text: modelData.name
                                    checkable: true
                                    checked: modelData.id === detailRoot.task.priority
                                    onTriggered: backend.updateTaskFields(detailRoot.task.id, { priority: modelData.id })
                                }
                                onObjectAdded: (index, object) => prioMenu.insertItem(index, object)
                                onObjectRemoved: (index, object) => prioMenu.removeItem(object)
                            }
                            MenuItem {
                                text: qsTr("No priority")
                                checkable: true
                                checked: !detailRoot.prioObj || !detailRoot.prioObj.id
                                onTriggered: backend.updateTaskFields(detailRoot.task.id, { priority: "none" })
                            }
                            MenuSeparator {}
                            MenuItem {
                                text: qsTr("Edit priorities")
                                onTriggered: hostWindow.openPriorityEditor()
                            }
                        }
                    }

                    // Project
                    SafeLabel { text: qsTr("Project"); color: theme.colors.muted; font.pixelSize: 12 }
                    Button {
                        Layout.fillWidth: true
                        flat: true
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        text: detailRoot.task.project && detailRoot.task.project.name ? detailRoot.task.project.name : qsTr("No project")
                        onClicked: projectMenu.popup()

                        Menu {
                            id: projectMenu
                            Material.roundedScale: theme.radius
                            MenuItem {
                                text: qsTr("No project")
                                checkable: true
                                checked: !detailRoot.task.project
                                onTriggered: backend.updateTaskFields(detailRoot.task.id, { projectId: "" })
                            }
                            Instantiator {
                                model: backend.projects
                                delegate: MenuItem {
                                    required property var modelData
                                    text: modelData.name
                                    checkable: true
                                    checked: Boolean(detailRoot.task.project && detailRoot.task.project.id === modelData.id)
                                    onTriggered: backend.updateTaskFields(detailRoot.task.id, { projectId: modelData.id })
                                }
                                onObjectAdded: (index, object) => projectMenu.insertItem(index + 1, object)
                                onObjectRemoved: (index, object) => projectMenu.removeItem(object)
                            }
                            MenuSeparator {}
                            MenuItem {
                                text: qsTr("Manage projects")
                                onTriggered: hostWindow.openProjectEditor()
                            }
                        }
                    }

                    // Assignee
                    SafeLabel { text: qsTr("Assignee"); color: theme.colors.muted; font.pixelSize: 12 }
                    Button {
                        Layout.fillWidth: true
                        flat: true
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        text: detailRoot.task.assignee && detailRoot.task.assignee.name
                            ? detailRoot.task.assignee.name : qsTr("Unassigned")
                        onClicked: assigneeMenu.popup()

                        Menu {
                            id: assigneeMenu
                            Material.roundedScale: theme.radius
                            MenuItem {
                                text: qsTr("Unassigned")
                                checkable: true
                                checked: !detailRoot.task.assignee
                                onTriggered: backend.updateTaskFields(detailRoot.task.id, { assignee: ({}) })
                            }
                            Instantiator {
                                model: backend.knownActors
                                delegate: MenuItem {
                                    required property var modelData
                                    text: modelData.name
                                    checkable: true
                                    checked: Boolean(detailRoot.task.assignee
                                        && ((modelData.kind === "user" && detailRoot.task.assignee.kind === "user")
                                            || (modelData.kind !== "user" && detailRoot.task.assignee.name === modelData.name)))
                                    onTriggered: backend.updateTaskFields(detailRoot.task.id, { assignee: modelData })
                                }
                                onObjectAdded: (index, object) => assigneeMenu.insertItem(index + 1, object)
                                onObjectRemoved: (index, object) => assigneeMenu.removeItem(object)
                            }
                        }
                    }

                    // Due Date
                    SafeLabel { text: qsTr("Due date"); color: theme.colors.muted; font.pixelSize: 12 }
                    Button {
                        id: dueBtn
                        Layout.fillWidth: true
                        flat: true
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        text: {
                            const _lang = translator.language
                            return detailRoot.task.dueDate ? backend.formatDueDate(detailRoot.task.dueDate) : qsTr("No due date")
                        }
                        onClicked: duePicker.open()

                        DueDatePicker {
                            id: duePicker
                            y: dueBtn.height
                            selectedDate: detailRoot.task.dueDate || ""
                            onDatePicked: function(dateStr) {
                                backend.updateTaskFields(detailRoot.task.id, { dueDate: dateStr })
                            }
                        }
                    }
                }

                // Labels
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    SafeLabel { text: qsTr("Labels"); color: theme.colors.muted; font.pixelSize: 12; font.bold: true }

                    Flow {
                        Layout.fillWidth: true
                        spacing: 6

                        Repeater {
                            model: detailRoot.task.labels || []
                            delegate: Rectangle {
                                required property string modelData
                                implicitWidth: lblRow.implicitWidth + 12
                                implicitHeight: 24
                                radius: Math.min(4, theme.radius)
                                color: theme.colors.selection

                                RowLayout {
                                    id: lblRow
                                    anchors.centerIn: parent
                                    spacing: 4
                                    SafeLabel { text: "#" + modelData; font.pixelSize: 12 }
                                    SafeLabel {
                                        visible: backend.connected
                                        text: "×"
                                        font.pixelSize: 12
                                        color: theme.colors.muted
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: backend.updateTaskLabels(detailRoot.task.id, [], [modelData])
                                        }
                                    }
                                }
                            }
                        }
                    }

                    RowLayout {
                        visible: backend.connected
                        Layout.fillWidth: true
                        spacing: 6

                        TextField {
                            id: newLabelField
                            Layout.fillWidth: true
                            placeholderText: qsTr("Add label")
                            maximumLength: 40
                            onAccepted: addLabelBtn.clicked()
                        }
                        Button {
                            id: addLabelBtn
                            text: qsTr("Add")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            enabled: newLabelField.text.trim() !== ""
                            Material.roundedScale: theme.radius
                            onClicked: {
                                backend.updateTaskLabels(detailRoot.task.id, [newLabelField.text.trim()], [])
                                newLabelField.text = ""
                            }
                        }
                    }
                }

                // Blockers
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        SafeLabel { Layout.fillWidth: true; text: qsTr("Blocked by"); color: theme.colors.muted; font.pixelSize: 12; font.bold: true }
                        Button {
                            visible: backend.connected
                            text: qsTr("+ Blocker")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: blockerMenu.popup()

                            Menu {
                                id: blockerMenu
                                Material.roundedScale: theme.radius
                                Instantiator {
                                    model: {
                                        const _rev = backend.revision
                                        return backend.blockerCandidatesForTask(detailRoot.task.id || "")
                                    }
                                    delegate: MenuItem {
                                        id: blkItem
                                        required property var modelData
                                        readonly property bool active: (detailRoot.task.blockedBy || []).indexOf(modelData.id) !== -1
                                        text: modelData.id + " " + modelData.title
                                        checkable: true
                                        checked: active
                                        contentItem: SafeLabel {
                                            leftPadding: blkItem.indicator ? blkItem.indicator.width + blkItem.spacing : 0
                                            text: blkItem.text
                                            font: blkItem.font
                                            color: theme.foreground
                                            verticalAlignment: Text.AlignVCenter
                                            elide: Text.ElideRight
                                        }
                                        onTriggered: {
                                            if (active) backend.updateTaskBlockers(detailRoot.task.id, [], [modelData.id])
                                            else backend.updateTaskBlockers(detailRoot.task.id, [modelData.id], [])
                                        }
                                    }
                                    onObjectAdded: (index, object) => blockerMenu.insertItem(index, object)
                                    onObjectRemoved: (index, object) => blockerMenu.removeItem(object)
                                }
                            }
                        }
                    }

                    Flow {
                        Layout.fillWidth: true
                        spacing: 6
                        visible: (detailRoot.task.blockedBy || []).length > 0

                        Repeater {
                            model: detailRoot.task.blockedBy || []
                            delegate: Rectangle {
                                required property string modelData
                                readonly property var other: {
                                    const _rev = backend.revision
                                    return backend.taskById(modelData)
                                }
                                readonly property bool open: other && !other.completedAt && !other.archivedAt
                                implicitWidth: blkRow.implicitWidth + 12
                                implicitHeight: 24
                                radius: Math.min(4, theme.radius)
                                color: open
                                    ? Qt.rgba(theme.colors.red.r, theme.colors.red.g, theme.colors.red.b, 0.16)
                                    : Qt.rgba(theme.colors.green.r, theme.colors.green.g, theme.colors.green.b, 0.16)

                                RowLayout {
                                    id: blkRow
                                    anchors.centerIn: parent
                                    spacing: 6
                                    SafeLabel {
                                        text: other && other.title ? (modelData + " " + other.title) : modelData
                                        font.pixelSize: 11
                                        color: open ? theme.colors.red : theme.colors.green
                                        elide: Text.ElideRight
                                        Layout.maximumWidth: 260
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: hostWindow.openTask(modelData)
                                        }
                                    }
                                    SafeLabel {
                                        visible: backend.connected
                                        text: "×"
                                        font.pixelSize: 12
                                        color: theme.colors.muted
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: backend.updateTaskBlockers(detailRoot.task.id, [], [modelData])
                                        }
                                    }
                                }
                            }
                        }
                    }

                    SafeLabel {
                        visible: (detailRoot.task.blockedBy || []).length === 0
                        text: qsTr("Nothing")
                        font.pixelSize: 12
                        color: theme.colors.muted
                    }

                    SafeLabel {
                        visible: detailRoot.blocksList.length > 0
                        text: qsTr("Blocks")
                        color: theme.colors.muted
                        font.pixelSize: 12
                        font.bold: true
                        Layout.topMargin: 4
                    }

                    Flow {
                        Layout.fillWidth: true
                        spacing: 6
                        visible: detailRoot.blocksList.length > 0

                        Repeater {
                            model: detailRoot.blocksList
                            delegate: Rectangle {
                                required property var modelData
                                implicitWidth: blksLbl.implicitWidth + 12
                                implicitHeight: 24
                                radius: Math.min(4, theme.radius)
                                color: theme.colors.selection

                                SafeLabel {
                                    id: blksLbl
                                    anchors.centerIn: parent
                                    text: modelData.id + " " + (modelData.title || "")
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                    width: Math.min(implicitWidth, 260)
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: hostWindow.openTask(modelData.id)
                                }
                            }
                        }
                    }
                }

                // Description (plain text, safe against untrusted Markdown/HTML)
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        SafeLabel { Layout.fillWidth: true; text: qsTr("Description"); color: theme.colors.muted; font.pixelSize: 12; font.bold: true }
                        Button {
                            visible: backend.connected && !detailRoot.editingDesc
                            text: detailRoot.task.description ? qsTr("Edit") : qsTr("Add")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: {
                                detailRoot.descBase = detailRoot.task.description || ""
                                descEditor.text = detailRoot.descBase
                                detailRoot.editingDesc = true
                                Qt.callLater(function() { descEditor.forceActiveFocus() })
                            }
                        }
                    }

                    SafeLabel {
                        visible: !detailRoot.editingDesc
                        Layout.fillWidth: true
                        text: detailRoot.task.description || qsTr("No description")
                        color: detailRoot.task.description ? theme.foreground : theme.colors.muted
                        wrapMode: Text.Wrap
                        font.pixelSize: 13
                    }

                    ColumnLayout {
                        visible: detailRoot.editingDesc
                        Layout.fillWidth: true
                        spacing: 6

                        ScrollView {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 150
                            TextArea {
                                id: descEditor
                                wrapMode: TextArea.Wrap
                                placeholderText: qsTr("Details, links, acceptance criteria")
                                Keys.onEscapePressed: detailRoot.editingDesc = false
                            }
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            Item { Layout.fillWidth: true }
                            Button {
                                text: qsTr("Cancel")
                                flat: true
                                focusPolicy: Qt.NoFocus
                                Material.roundedScale: theme.radius
                                onClicked: detailRoot.editingDesc = false
                            }
                            AccentButton {
                                text: qsTr("Save")
                                enabled: backend.connected
                                onClicked: {
                                    var next = descEditor.text
                                    detailRoot.editingDesc = false
                                    if (next !== detailRoot.descBase) {
                                        backend.updateTaskFields(detailRoot.task.id, { description: next },
                                                                 { description: detailRoot.descBase })
                                    }
                                }
                            }
                        }
                    }
                }

                // Checklist
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    readonly property var items: detailRoot.task.checklist || []
                    readonly property int doneCount: {
                        let n = 0
                        for (let i = 0; i < items.length; ++i)
                            if (items[i].done) ++n
                        return n
                    }

                    SafeLabel {
                        text: parent.items.length > 0
                            ? qsTr("Checklist %1/%2").arg(parent.doneCount).arg(parent.items.length)
                            : qsTr("Checklist")
                        color: theme.colors.muted
                        font.pixelSize: 12
                        font.bold: true
                    }

                    ProgressBar {
                        visible: parent.items.length > 0
                        Layout.fillWidth: true
                        value: parent.items.length > 0 ? parent.doneCount / parent.items.length : 0
                    }

                    Repeater {
                        model: parent.items
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 6

                            CheckBox {
                                checked: Boolean(modelData.done)
                                enabled: backend.connected
                                focusPolicy: Qt.NoFocus
                                onClicked: backend.updateChecklistItem(detailRoot.task.id, modelData.id, null, !modelData.done)
                            }
                            SafeLabel {
                                Layout.fillWidth: true
                                text: modelData.text || ""
                                wrapMode: Text.Wrap
                                font.strikeout: Boolean(modelData.done)
                                color: modelData.done ? theme.colors.muted : theme.foreground
                            }
                            ToolButton {
                                visible: backend.connected
                                text: "×"
                                implicitWidth: 26
                                implicitHeight: 26
                                padding: 0
                                focusPolicy: Qt.NoFocus
                                onClicked: backend.removeChecklistItem(detailRoot.task.id, modelData.id)
                            }
                        }
                    }

                    RowLayout {
                        visible: backend.connected
                        Layout.fillWidth: true
                        spacing: 6

                        TextField {
                            id: newCheckField
                            Layout.fillWidth: true
                            placeholderText: qsTr("Add checklist item")
                            maximumLength: 500
                            onAccepted: addCheckBtn.clicked()
                        }
                        Button {
                            id: addCheckBtn
                            text: qsTr("Add")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            enabled: newCheckField.text.trim() !== ""
                            Material.roundedScale: theme.radius
                            onClicked: {
                                backend.addChecklistItem(detailRoot.task.id, newCheckField.text.trim())
                                newCheckField.text = ""
                            }
                        }
                    }
                }

                // Comments
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    readonly property var commentList: detailRoot.task.comments || []

                    SafeLabel {
                        text: parent.commentList.length > 0
                            ? qsTr("Comments (%1)").arg(parent.commentList.length)
                            : qsTr("Comments")
                        color: theme.colors.muted
                        font.pixelSize: 12
                        font.bold: true
                    }

                    Repeater {
                        model: parent.commentList
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: cmtCol.implicitHeight + 16
                            radius: Math.min(6, theme.radius)
                            color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))
                            border.width: 1
                            border.color: theme.colors.selection

                            ColumnLayout {
                                id: cmtCol
                                anchors.fill: parent
                                anchors.margins: 8
                                spacing: 4

                                RowLayout {
                                    Layout.fillWidth: true
                                    SafeLabel {
                                        Layout.fillWidth: true
                                        text: modelData.author && modelData.author.name ? modelData.author.name : ""
                                        font.bold: true
                                        font.pixelSize: 12
                                    }
                                    SafeLabel {
                                        text: {
                                            const _lang = translator.language
                                            return modelData.at ? backend.formatAgo(modelData.at) : ""
                                        }
                                        font.pixelSize: 11
                                        color: theme.colors.muted
                                    }
                                    ToolButton {
                                        visible: backend.connected
                                        text: "×"
                                        implicitWidth: 22
                                        implicitHeight: 22
                                        padding: 0
                                        focusPolicy: Qt.NoFocus
                                        onClicked: backend.deleteComment(detailRoot.task.id, modelData.id)
                                    }
                                }
                                SafeLabel {
                                    Layout.fillWidth: true
                                    text: modelData.body || ""
                                    wrapMode: Text.Wrap
                                    font.pixelSize: 13
                                }
                            }
                        }
                    }

                    RowLayout {
                        visible: backend.connected
                        Layout.fillWidth: true
                        spacing: 6

                        TextField {
                            id: commentInput
                            Layout.fillWidth: true
                            placeholderText: qsTr("Write a comment")
                            maximumLength: 10000
                            onAccepted: sendCommentBtn.clicked()
                        }
                        AccentButton {
                            id: sendCommentBtn
                            text: qsTr("Send")
                            enabled: commentInput.text.trim() !== ""
                            onClicked: {
                                backend.addComment(detailRoot.task.id, commentInput.text.trim())
                                commentInput.text = ""
                            }
                        }
                    }
                }

                // Activity
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        SafeLabel { Layout.fillWidth: true; text: qsTr("Activity"); color: theme.colors.muted; font.pixelSize: 12; font.bold: true }
                        Button {
                            text: detailRoot.showActivity ? qsTr("Hide") : qsTr("Show")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: detailRoot.showActivity = !detailRoot.showActivity
                        }
                    }

                    Repeater {
                        model: detailRoot.showActivity ? (detailRoot.task.activity || []).slice().reverse() : []
                        delegate: SafeLabel {
                            required property var modelData
                            Layout.fillWidth: true
                            text: {
                                const _lang = translator.language
                                return (modelData.actor && modelData.actor.name ? modelData.actor.name + " " : "")
                                       + (modelData.text || "") + " · " + backend.formatAgo(modelData.at || "")
                            }
                            font.pixelSize: 11
                            color: theme.colors.muted
                            wrapMode: Text.Wrap
                        }
                    }
                }

                Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

                // Footer actions
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8

                    Button {
                        visible: !detailRoot.isArchived
                        text: qsTr("Archive")
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            var id = detailRoot.task.id
                            hostWindow.closeTask()
                            backend.archiveTasks([id])
                        }
                    }
                    Button {
                        visible: detailRoot.isArchived
                        text: qsTr("Restore")
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: backend.restoreTasks([detailRoot.task.id])
                    }

                    Item { Layout.fillWidth: true }

                    Button {
                        visible: !detailRoot.confirmingDelete
                        text: qsTr("Delete")
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: detailRoot.confirmingDelete = true
                    }
                    Button {
                        visible: detailRoot.confirmingDelete
                        text: qsTr("Delete forever")
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            var id = detailRoot.task.id
                            detailRoot.confirmingDelete = false
                            hostWindow.closeTask()
                            backend.deleteTasks([id])
                        }
                    }
                    Button {
                        visible: detailRoot.confirmingDelete
                        text: qsTr("Cancel")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: detailRoot.confirmingDelete = false
                    }
                }
            }
        }
    }
}
