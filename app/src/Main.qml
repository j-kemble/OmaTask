import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

ApplicationWindow {
    id: win
    width: 1240
    height: 800
    minimumWidth: 760
    minimumHeight: 520
    visible: true
    title: qsTr("OmaTask")
    color: theme.background

    Material.theme: theme.light ? Material.Light : Material.Dark
    Material.accent: theme.accent
    Material.background: theme.background
    Material.foreground: theme.foreground

    readonly property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft

    // 0 = Tiled, 1 = Board, 2 = List, 3 = Archive
    property int viewMode: 0
    property string openTaskId: ""
    property string addingColumnId: ""
    property string maximizedColumnId: ""

    // The title in the inline "add task" field, the title that is being saved, and why the last try
    // failed. They are here because a new board or another view replaces the field.
    property string addingText: ""
    property string addingSent: ""
    property string addingSentColumnId: ""
    property string addingError: ""
    property int addingToken: 0
    readonly property bool adding: addingToken !== 0

    readonly property bool hasUnsavedText: backend.unsavedCount > 0 || quickAddDialog.holdsText
                                           || adding || addingText.trim() !== ""
    property bool quitting: false

    // Filters
    property string searchQuery: ""
    property string filterProjectId: ""
    property string filterAssignee: ""
    property var filterPriorities: []
    property var filterLabels: []

    readonly property int activeFilterCount: (filterAssignee !== "" ? 1 : 0)
                                             + filterPriorities.length
                                             + filterLabels.length
    readonly property bool hasAnyFilter: searchQuery !== "" || filterProjectId !== "" || activeFilterCount > 0

    readonly property var openTaskObj: {
        // Touch backend.revision so this re-evaluates on every board update.
        var _rev = backend.revision
        if (openTaskId === "") return null
        var t = backend.taskById(openTaskId)
        return (t && t.id) ? t : null
    }

    // Disable single-key shortcuts while any dialog is open or a text input has focus.
    readonly property bool textInputFocused: {
        var f = win.activeFocusItem
        if (!f) return false
        return (f instanceof TextInput) || (f instanceof TextEdit)
    }
    readonly property bool modalOpen: quickAddDialog.opened || columnEditor.opened
                                      || priorityEditor.opened || projectEditor.opened
                                      || notesDialog.opened || conflictDialog.opened
                                      || unsavedDialog.opened || help.opened
    readonly property bool typing: textInputFocused || modalOpen

    // --- Drag-and-drop state ---
    property var dragTask: null
    property real dragX: 0
    property real dragY: 0
    property real dragGrabX: 0
    property real dragGrabY: 0
    property real dragCardWidth: 260
    property string dropColumnId: ""
    property var dropPlacement: null
    property real dropLineY: -1
    property var columnRefs: []

    function registerColumn(colItem) {
        if (columnRefs.indexOf(colItem) === -1)
            columnRefs.push(colItem)
    }

    function unregisterColumn(colItem) {
        var idx = columnRefs.indexOf(colItem)
        if (idx !== -1)
            columnRefs.splice(idx, 1)
    }

    function startDrag(task, cardItem, wx, wy, grabX, grabY) {
        backend.holdBoard(true)
        dragTask = task
        dragX = wx
        dragY = wy
        dragGrabX = grabX
        dragGrabY = grabY
        dragCardWidth = cardItem ? cardItem.width : 260
        dropColumnId = ""
        dropPlacement = null
        dropLineY = -1
        updateDropTarget()
    }

    function moveDrag(wx, wy) {
        if (!dragTask) return
        dragX = wx
        dragY = wy
        updateDropTarget()
    }

    function cancelDrag() {
        backend.holdBoard(false)
        dragTask = null
        dropColumnId = ""
        dropPlacement = null
        dropLineY = -1
    }

    function finishDrag(wx, wy) {
        if (!dragTask) return
        dragX = wx
        dragY = wy
        updateDropTarget()
        var task = dragTask
        var colId = dropColumnId
        var place = dropPlacement
        cancelDrag()
        if (task && colId !== "" && place !== null)
            backend.moveTask(task.id, colId, place)
    }

    function updateDropTarget() {
        if (!dragTask) return
        let hitCol = null
        let bestDist = 1e9
        for (let i = 0; i < columnRefs.length; ++i) {
            const col = columnRefs[i]
            if (!col || !col.visible) continue
            // Ignore columns belonging to inactive StackLayout pages.
            let p = col
            let ancestorVisible = true
            while (p && p !== win.contentItem) {
                if (!p.visible) { ancestorVisible = false; break }
                p = p.parent
            }
            if (!ancestorVisible) continue

            const pt = win.contentItem.mapToItem(col, dragX, dragY)
            const dx = Math.max(-pt.x, pt.x - col.width, 0)
            const dy = Math.max(-pt.y, pt.y - col.height, 0)
            const dist = Math.max(dx, dy)
            if (dist < 14 && dist < bestDist) {
                bestDist = dist
                hitCol = col
            }
        }
        if (!hitCol) {
            dropColumnId = ""
            dropPlacement = null
            dropLineY = -1
            return
        }

        const list = hitCol.listViewRef()
        const listPt = win.contentItem.mapToItem(list, dragX, dragY)
        const contentYPos = listPt.y + list.contentY
        const tasks = hitCol.tasks || []
        const draggedId = dragTask.id

        // Find the insertion slot among visible delegates in the target ListView.
        let beforeId = ""
        let afterId = ""
        let lineY = 2
        let lastVisibleId = ""
        let lastBottom = 2

        for (let j = 0; j < tasks.length; ++j) {
            const t = tasks[j]
            if (t.id === draggedId) continue
            const delegateItem = list.itemAtIndex(j)
            if (!delegateItem) continue
            const mid = delegateItem.y + delegateItem.height / 2
            if (contentYPos < mid) {
                beforeId = t.id
                lineY = Math.max(2, delegateItem.y - 5)
                break
            }
            lastVisibleId = t.id
            lastBottom = delegateItem.y + delegateItem.height + 3
        }

        dropColumnId = hitCol.column.id
        if (beforeId !== "") {
            dropPlacement = { beforeId: beforeId }
            dropLineY = lineY
        } else if (lastVisibleId !== "") {
            afterId = lastVisibleId
            dropPlacement = { afterId: afterId }
            dropLineY = lastBottom
        } else {
            dropPlacement = "bottom"
            dropLineY = 2
        }
    }

    Timer {
        id: dragAutoScroll
        interval: 24
        repeat: true
        running: win.dragTask !== null
        onTriggered: {
            if (!win.dragTask) return
            let changed = false
            // Auto-scroll hovered column vertically.
            for (let i = 0; i < win.columnRefs.length; ++i) {
                const col = win.columnRefs[i]
                if (!col || !col.visible || col.column.id !== win.dropColumnId) continue
                const list = col.listViewRef()
                const pt = win.contentItem.mapToItem(list, win.dragX, win.dragY)
                const maxY = Math.max(0, list.contentHeight - list.height)
                if (pt.y < 44 && list.contentY > 0) {
                    list.contentY = Math.max(0, list.contentY - 12)
                    changed = true
                } else if (pt.y > list.height - 44 && list.contentY < maxY) {
                    list.contentY = Math.min(maxY, list.contentY + 12)
                    changed = true
                }
            }
            // Auto-scroll BoardView horizontally.
            if (win.viewMode === 1 && boardLoader.item) {
                const flick = boardLoader.item.flickableRef()
                const bpt = win.contentItem.mapToItem(flick, win.dragX, win.dragY)
                const maxX = Math.max(0, flick.contentWidth - flick.width)
                if (bpt.x < 56 && flick.contentX > 0) {
                    flick.contentX = Math.max(0, flick.contentX - 16)
                    changed = true
                } else if (bpt.x > flick.width - 56 && flick.contentX < maxX) {
                    flick.contentX = Math.min(maxX, flick.contentX + 16)
                    changed = true
                }
            }
            if (changed)
                win.updateDropTarget()
        }
    }

    // --- Navigation / action helpers ---
    function openTask(taskId) {
        openTaskId = taskId
    }

    function closeTask() {
        openTaskId = ""
    }

    function switchView(nextMode) {
        maximizedColumnId = ""
        addingColumnId = ""
        viewMode = nextMode
    }

    function openQuickAdd() {
        var col = maximizedColumnId !== ""
            ? maximizedColumnId
            : (backend.columns.length > 0 ? backend.columns[0].id : "")
        quickAddDialog.openWith(col, filterProjectId)
    }

    // Adds the task in the inline field. Its title stays there until the service has it.
    function submitAdding(columnId) {
        const title = addingText.trim()
        if (title === "" || adding || !backend.connected) return
        addingError = ""
        addingSent = addingText
        addingSentColumnId = columnId
        addingToken = backend.createTask(title, columnId, "", "none", filterProjectId, "", [], "top")
    }

    function finishAdding(ok, message) {
        addingToken = 0
        if (ok) {
            // What was typed behind the title while it was saved is the start of the next one.
            if (addingText.startsWith(addingSent))
                addingText = addingText.slice(addingSent.length)
            return
        }
        if (addingText.trim() === "") addingText = addingSent
        if (addingColumnId === "") addingColumnId = addingSentColumnId
        addingError = message
    }

    function cancelAdding() {
        addingColumnId = ""
        addingText = ""
        addingError = ""
    }

    function quit() {
        quitting = true
        Qt.quit()
    }

    // Typed text gets a moment to be saved. If that fails, the user decides.
    onClosing: function(close) {
        if (quitting) return
        notesDialog.flushNoteSave()
        if (!hasUnsavedText) return
        close.accepted = false
        quitCheck.restart()
    }
    onHasUnsavedTextChanged: if (!hasUnsavedText && quitCheck.running) Qt.callLater(quit)

    Timer {
        id: quitCheck
        interval: 400
        onTriggered: {
            if (win.hasUnsavedText) unsavedDialog.open()
            else win.quit()
        }
    }

    function openPriorityEditor() { priorityEditor.open() }
    function openProjectEditor() { projectEditor.open() }

    function toggleInList(arr, value) {
        var next = arr.slice()
        var idx = next.indexOf(value)
        if (idx === -1) next.push(value)
        else next.splice(idx, 1)
        return next
    }

    function clearFilters() {
        searchQuery = ""
        filterProjectId = ""
        filterAssignee = ""
        filterPriorities = []
        filterLabels = []
    }

    Connections {
        target: backend
        function onQuickAddRequested() {
            win.openQuickAdd()
        }
        function onOpenTaskRequested(taskId) {
            win.openTask(taskId)
        }
        function onConflictChanged() {
            if (backend.conflict && backend.conflict.id)
                conflictDialog.open()
            else
                conflictDialog.close()
        }
        function onTaskCreateFinished(token, ok, message) {
            if (win.adding && token === win.addingToken)
                win.finishAdding(ok, message)
        }
        function onBoardChanged() {
            // Follow column rename for maximized/adding IDs.
            if (win.maximizedColumnId !== "") {
                const mc = backend.columnById(win.maximizedColumnId)
                win.maximizedColumnId = (mc && mc.id) ? mc.id : ""
            }
            if (win.addingColumnId !== "") {
                const ac = backend.columnById(win.addingColumnId)
                win.addingColumnId = (ac && ac.id) ? ac.id : ""
            }
        }
    }

    // --- Keyboard shortcuts ---
    Shortcut { sequence: "N"; enabled: !win.typing && backend.connected; onActivated: win.openQuickAdd() }
    Shortcut { sequence: "/"; enabled: !win.typing; onActivated: searchField.forceActiveFocus() }
    Shortcut { sequence: "T"; enabled: !win.typing; onActivated: win.switchView(0) }
    Shortcut { sequence: "B"; enabled: !win.typing; onActivated: win.switchView(1) }
    Shortcut { sequence: "L"; enabled: !win.typing; onActivated: win.switchView(2) }
    Shortcut { sequence: "A"; enabled: !win.typing; onActivated: win.switchView(3) }
    Shortcut { sequence: "O"; enabled: !win.typing; onActivated: notesDialog.open() }
    Shortcut { sequence: "?"; enabled: !win.typing; onActivated: help.opened ? help.close() : help.open() }
    Shortcut { sequence: "F1"; onActivated: help.opened ? help.close() : help.open() }
    Shortcut { sequence: "Ctrl+Q"; onActivated: win.close() }
    Shortcut { sequence: "Q"; enabled: !win.typing; onActivated: win.close() }
    Shortcut {
        sequence: "Escape"
        enabled: !win.modalOpen
        onActivated: {
            if (win.dragTask) win.cancelDrag()
            else if (win.addingColumnId !== "") win.cancelAdding()
            else if (win.openTaskId !== "") win.openTaskId = ""
            else if (win.maximizedColumnId !== "") win.maximizedColumnId = ""
            else if (searchField.activeFocus) {
                win.searchQuery = ""
                searchField.focus = false
            }
        }
    }

    Item {
        anchors.fill: parent
        LayoutMirroring.enabled: win.rightToLeft
        LayoutMirroring.childrenInherit: true

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

            // Top Toolbar
            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: 54
                color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.02))

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    spacing: 8

                    // View switcher
                    RowLayout {
                        spacing: 2

                        Repeater {
                            model: [
                                { idx: 0, label: qsTr("Tiled") },
                                { idx: 1, label: qsTr("Board") },
                                { idx: 2, label: qsTr("List") },
                                { idx: 3, label: qsTr("Archive") }
                            ]
                            delegate: Button {
                                id: tabBtn
                                required property var modelData
                                readonly property bool active: win.viewMode === modelData.idx
                                objectName: "viewTab_" + modelData.idx
                                text: modelData.label
                                flat: !active
                                highlighted: active
                                focusPolicy: Qt.NoFocus
                                leftPadding: 12
                                rightPadding: 12
                                topPadding: 6
                                bottomPadding: 6
                                implicitHeight: 34
                                Material.roundedScale: theme.radius
                                background: Rectangle {
                                    radius: Math.min(6, theme.radius)
                                    color: tabBtn.active
                                        ? theme.accent
                                        : (tabBtn.hovered ? theme.colors.selection : "transparent")
                                }
                                font.weight: active ? Font.Medium : Font.Normal
                                contentItem: SafeLabel {
                                    text: tabBtn.text
                                    font: tabBtn.font
                                    color: tabBtn.active ? theme.accentForeground : theme.foreground
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                onClicked: win.switchView(modelData.idx)
                            }
                        }
                    }

                    // Search box
                    TextField {
                        id: searchField
                        objectName: "searchField"
                        Layout.preferredWidth: 210
                        Layout.maximumWidth: 260
                        Layout.preferredHeight: 36
                        topPadding: 6
                        bottomPadding: 6
                        placeholderText: qsTr("Search tasks (/)")
                        text: win.searchQuery
                        onTextChanged: win.searchQuery = text
                        Keys.onEscapePressed: {
                            win.searchQuery = ""
                            focus = false
                        }
                    }

                    // Project filter
                    SafeButton {
                        text: {
                            if (win.filterProjectId === "") return qsTr("All projects")
                            for (let i = 0; i < backend.projects.length; ++i)
                                if (backend.projects[i].id === win.filterProjectId)
                                    return backend.projects[i].name
                            return qsTr("Project")
                        }
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: projFilterMenu.popup()

                        Menu {
                            id: projFilterMenu
                            Material.roundedScale: theme.radius
                            MenuItem {
                                text: qsTr("All projects")
                                checkable: true
                                checked: win.filterProjectId === ""
                                onTriggered: win.filterProjectId = ""
                            }
                            Instantiator {
                                model: backend.projects
                                delegate: SafeMenuItem {
                                    required property var modelData
                                    text: modelData.name
                                    checkable: true
                                    checked: win.filterProjectId === modelData.id
                                    onTriggered: win.filterProjectId = modelData.id
                                }
                                onObjectAdded: (index, object) => projFilterMenu.insertItem(index + 1, object)
                                onObjectRemoved: (index, object) => projFilterMenu.removeItem(object)
                            }
                            MenuSeparator {}
                            MenuItem {
                                text: qsTr("Manage projects")
                                onTriggered: projectEditor.open()
                            }
                        }
                    }

                    // Filter menu (priority / assignee / labels)
                    Button {
                        text: win.activeFilterCount > 0
                            ? qsTr("Filter (%1)").arg(win.activeFilterCount)
                            : qsTr("Filter")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: filterMenu.popup()

                        Menu {
                            id: filterMenu
                            Material.roundedScale: theme.radius

                            Menu {
                                id: priorityFilterSubMenu
                                title: qsTr("Priority")
                                Instantiator {
                                    model: backend.priorities
                                    delegate: SafeMenuItem {
                                        required property var modelData
                                        text: modelData.name
                                        checkable: true
                                        checked: win.filterPriorities.indexOf(modelData.id) !== -1
                                        onTriggered: win.filterPriorities = win.toggleInList(win.filterPriorities, modelData.id)
                                    }
                                    onObjectAdded: (index, object) => priorityFilterSubMenu.insertItem(index, object)
                                    onObjectRemoved: (index, object) => priorityFilterSubMenu.removeItem(object)
                                }
                                MenuItem {
                                    text: qsTr("No priority")
                                    checkable: true
                                    checked: win.filterPriorities.indexOf("none") !== -1
                                    onTriggered: win.filterPriorities = win.toggleInList(win.filterPriorities, "none")
                                }
                            }

                            Menu {
                                id: assigneeFilterSubMenu
                                title: qsTr("Assignee")
                                MenuItem {
                                    text: qsTr("Anyone")
                                    checkable: true
                                    checked: win.filterAssignee === ""
                                    onTriggered: win.filterAssignee = ""
                                }
                                MenuItem {
                                    text: qsTr("Unassigned")
                                    checkable: true
                                    checked: win.filterAssignee === "unassigned"
                                    onTriggered: win.filterAssignee = "unassigned"
                                }
                                Instantiator {
                                    model: backend.knownActors
                                    delegate: SafeMenuItem {
                                        required property var modelData
                                        readonly property string aKey: modelData.kind === "user"
                                            ? "user"
                                            : (modelData.agentId || ("agent:" + modelData.name))
                                        text: modelData.name
                                        checkable: true
                                        checked: win.filterAssignee === aKey
                                        onTriggered: win.filterAssignee = aKey
                                    }
                                    onObjectAdded: (index, object) => assigneeFilterSubMenu.insertItem(index + 2, object)
                                    onObjectRemoved: (index, object) => assigneeFilterSubMenu.removeItem(object)
                                }
                            }

                            Menu {
                                id: labelFilterSubMenu
                                title: qsTr("Label")
                                enabled: backend.allLabels.length > 0
                                Instantiator {
                                    model: backend.allLabels
                                    delegate: SafeMenuItem {
                                        required property string modelData
                                        text: "#" + modelData
                                        checkable: true
                                        checked: win.filterLabels.indexOf(modelData) !== -1
                                        onTriggered: win.filterLabels = win.toggleInList(win.filterLabels, modelData)
                                    }
                                    onObjectAdded: (index, object) => labelFilterSubMenu.insertItem(index, object)
                                    onObjectRemoved: (index, object) => labelFilterSubMenu.removeItem(object)
                                }
                            }
                        }
                    }

                    Button {
                        visible: win.hasAnyFilter
                        text: qsTr("Clear")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: win.clearFilters()
                    }

                    Button {
                        text: qsTr("Priorities")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: priorityEditor.open()
                    }

                    Button {
                        objectName: "notesButton"
                        text: qsTr("Notes")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: notesDialog.open()
                    }

                    Item { Layout.fillWidth: true }

                    SafeLabel {
                        objectName: "openCountLabel"
                        text: qsTr("%Ln open", "", backend.openCount)
                        font.pixelSize: 12
                        color: theme.colors.muted
                    }

                    AccentButton {
                        objectName: "newTaskButton"
                        text: qsTr("New task")
                        enabled: backend.connected
                        onClicked: win.openQuickAdd()
                    }
                }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

            // Disconnected / read-only banner
            Rectangle {
                visible: !backend.connected
                Layout.fillWidth: true
                implicitHeight: Math.max(36, discRow.implicitHeight + 10)
                color: Qt.rgba(theme.colors.red.r, theme.colors.red.g, theme.colors.red.b, 0.14)

                RowLayout {
                    id: discRow
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 12
                    spacing: 10

                    SafeLabel {
                        objectName: "offlineBanner"
                        Layout.fillWidth: true
                        text: backend.loaded
                            ? qsTr("Service offline (read-only): %1").arg(backend.serviceError || qsTr("Reconnecting..."))
                            : qsTr("The OmaTask service is not running: %1").arg(backend.serviceError || qsTr("Waiting for service..."))
                        color: theme.colors.red
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }

                    Button {
                        text: qsTr("Retry")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: backend.reconnect()
                    }
                }
            }

            // Board notice banner
            Rectangle {
                visible: backend.notice !== ""
                Layout.fillWidth: true
                implicitHeight: Math.max(36, noticeRow.implicitHeight + 10)
                color: Qt.rgba(theme.colors.yellow.r, theme.colors.yellow.g, theme.colors.yellow.b, 0.15)

                RowLayout {
                    id: noticeRow
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 12
                    spacing: 10

                    SafeLabel {
                        Layout.fillWidth: true
                        text: backend.notice
                        color: theme.colors.yellow
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }

                    Button {
                        text: qsTr("Dismiss")
                        flat: true
                        enabled: backend.connected
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: backend.dismissNotice()
                    }
                }
            }

            // Main content + detail side drawer
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0

                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true

                    StackLayout {
                        anchors.fill: parent
                        visible: backend.loaded
                        currentIndex: win.viewMode

                        // Only the view on screen exists. A hidden one would filter and lay out the
                        // board again after each change and each letter in the search field.
                        Loader {
                            active: win.viewMode === 0
                            sourceComponent: TiledView {
                                hostWindow: win
                                addingColumnId: win.addingColumnId
                                maximizedColumnId: win.maximizedColumnId
                                onRequestAdd: function(cid) { win.addingColumnId = cid }
                                onRequestCancelAdd: win.cancelAdding()
                                onRequestEditColumn: function(col) { columnEditor.openEdit(col) }
                                onRequestCreateColumn: columnEditor.openCreate()
                                onRequestMaximize: function(cid) { win.maximizedColumnId = cid }
                            }
                        }

                        Loader {
                            id: boardLoader
                            active: win.viewMode === 1
                            sourceComponent: BoardView {
                                hostWindow: win
                                addingColumnId: win.addingColumnId
                                onRequestAdd: function(cid) { win.addingColumnId = cid }
                                onRequestCancelAdd: win.cancelAdding()
                                onRequestEditColumn: function(col) { columnEditor.openEdit(col) }
                                onRequestCreateColumn: columnEditor.openCreate()
                            }
                        }

                        Loader {
                            active: win.viewMode === 2
                            sourceComponent: TaskListView {
                                hostWindow: win
                                addingColumnId: win.addingColumnId
                                onRequestAdd: function(cid) { win.addingColumnId = cid }
                                onRequestCancelAdd: win.cancelAdding()
                            }
                        }

                        Loader {
                            active: win.viewMode === 3
                            sourceComponent: ArchiveView { hostWindow: win }
                        }
                    }

                    // Initial empty/connecting state before first snapshot arrives
                    ColumnLayout {
                        anchors.centerIn: parent
                        visible: !backend.loaded
                        spacing: 12

                        SafeLabel {
                            Layout.alignment: Qt.AlignHCenter
                            text: backend.connected ? qsTr("Loading board...") : qsTr("Waiting for OmaTask service")
                            font.pixelSize: 18
                            font.bold: true
                        }
                        SafeLabel {
                            Layout.alignment: Qt.AlignHCenter
                            text: backend.connected
                                ? qsTr("Subscribing to live updates")
                                : qsTr("Start omatask.service or check OMATASK_SOCKET")
                            font.pixelSize: 13
                            color: theme.colors.muted
                        }
                    }
                }

                // Task detail side drawer
                Loader {
                    active: win.openTaskObj !== null
                    visible: active
                    Layout.preferredWidth: 420
                    Layout.fillHeight: true
                    sourceComponent: TaskDetail {
                        task: win.openTaskObj
                        hostWindow: win
                    }
                }
            }
        }

        // Toast bar
        Rectangle {
            visible: backend.toastMessage !== ""
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.bottom: parent.bottom
            anchors.bottomMargin: 18
            implicitWidth: Math.min(parent.width - 40, toastRow.implicitWidth + 24)
            implicitHeight: 38
            radius: Math.min(8, Math.max(4, theme.radius))
            color: backend.toastIsError ? theme.colors.red : theme.colors.selection
            z: 90

            RowLayout {
                id: toastRow
                anchors.centerIn: parent
                spacing: 10
                SafeLabel {
                    text: backend.toastMessage
                    color: backend.toastIsError ? "white" : theme.foreground
                    font.pixelSize: 13
                }
            }

            MouseArea {
                anchors.fill: parent
                onClicked: backend.dismissToast()
            }
        }
    }

    // Drag ghost card (positioned directly in unmirrored window coordinates)
    Rectangle {
        visible: win.dragTask !== null
        x: win.dragX - win.dragGrabX
        y: win.dragY - win.dragGrabY
        width: win.dragCardWidth
        height: ghostCol.implicitHeight + 20
        radius: Math.min(6, Math.max(2, theme.radius))
        color: theme.background
        border.width: 2
        border.color: theme.accent
        opacity: 0.92
        z: 100

        ColumnLayout {
            id: ghostCol
            anchors.fill: parent
            anchors.margins: 10
            spacing: 4
            LayoutMirroring.enabled: win.rightToLeft
            LayoutMirroring.childrenInherit: true

            SafeLabel {
                text: win.dragTask ? (win.dragTask.id || "") : ""
                font.pixelSize: 11
                color: theme.accent
            }
            SafeLabel {
                Layout.fillWidth: true
                text: win.dragTask ? (win.dragTask.title || "") : ""
                font.pixelSize: 13
                font.bold: true
                wrapMode: Text.Wrap
                maximumLineCount: 2
                elide: Text.ElideRight
            }
        }
    }

    // Dialogs
    QuickAddDialog { id: quickAddDialog; objectName: "quickAddDialog" }
    ColumnEditorDialog { id: columnEditor; objectName: "columnEditor" }
    PriorityEditorDialog { id: priorityEditor; objectName: "priorityEditor" }
    ProjectEditorDialog { id: projectEditor; objectName: "projectEditor" }
    NotesDialog { id: notesDialog; objectName: "notesDialog" }
    ConflictDialog { id: conflictDialog; objectName: "conflictDialog" }
    UnsavedDialog { id: unsavedDialog; objectName: "unsavedDialog"; onQuitAnyway: win.quit() }

    // Keyboard shortcuts popup
    Popup {
        id: help
        objectName: "help"
        anchors.centerIn: Overlay.overlay
        modal: true
        focus: true
        padding: 24
        Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }
        background: Rectangle {
            color: theme.background
            border.color: theme.colors.selection
            border.width: 1
            radius: theme.radius
        }

        ColumnLayout {
            spacing: 8
            LayoutMirroring.enabled: win.rightToLeft
            LayoutMirroring.childrenInherit: true

            SafeLabel {
                text: qsTr("Keyboard shortcuts")
                font.pixelSize: 16
                font.bold: true
                Layout.bottomMargin: 6
            }

            Repeater {
                model: [
                    { keys: "N", action: qsTr("New task") },
                    { keys: "/", action: qsTr("Search tasks") },
                    { keys: "T", action: qsTr("Tiled view") },
                    { keys: "B", action: qsTr("Board view") },
                    { keys: "L", action: qsTr("List view") },
                    { keys: "A", action: qsTr("Archive view") },
                    { keys: "O", action: qsTr("Open notes") },
                    { keys: "Esc", action: qsTr("Close panel or clear") },
                    { keys: "? / F1", action: qsTr("Show or hide the shortcuts") },
                    { keys: "Q / Ctrl+Q", action: qsTr("Quit") }
                ]
                delegate: RowLayout {
                    required property var modelData
                    spacing: 24

                    SafeLabel {
                        Layout.preferredWidth: 88
                        text: modelData.keys
                        color: theme.accent
                        font.bold: true
                    }
                    SafeLabel { text: modelData.action }
                }
            }
        }
    }
}
