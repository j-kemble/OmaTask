import QtQuick
import QtQuick.Controls

Item {
    id: tiledRoot
    objectName: "tiledView"

    required property var hostWindow
    property string addingColumnId: ""
    property string maximizedColumnId: ""
    property string focusedColumnId: ""

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()
    signal requestMaximize(string columnId)
    signal requestFocusColumn(string columnId)

    readonly property real windowGap: 12
    readonly property real minWindowWidth: 240
    readonly property real overscan: 120
    readonly property var widthPresets: [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1.0]

    readonly property string effectiveFocusedId: {
        const cols = backend.columns
        if (!cols || cols.length === 0)
            return ""
        if (focusedColumnId !== "" && indexOfColumn(focusedColumnId) !== -1)
            return focusedColumnId
        return cols[0].id
    }

    // Depends only on columns, viewport width, saved fractions, and maximize state (never backend.revision or contentX).
    readonly property var columnGeometries: {
        const cols = backend.columns
        const vw = stripFlick.width
        const _fractions = hostWindow ? hostWindow.tiledWidthFractions : null
        const maxId = tiledRoot.maximizedColumnId
        const out = []
        let cursorX = 0
        for (let i = 0; i < cols.length; ++i) {
            const col = cols[i]
            const f = (maxId === col.id) ? 1.0 : (hostWindow ? hostWindow.tiledFractionFor(col.id) : 0.5)
            const w = vw <= 0
                ? tiledRoot.minWindowWidth
                : Math.max(tiledRoot.minWindowWidth, Math.min(vw, Math.round(f * (vw + tiledRoot.windowGap) - tiledRoot.windowGap)))
            out.push({ id: col.id, x: cursorX, width: w, fraction: f })
            cursorX += w + tiledRoot.windowGap
        }
        return out
    }

    readonly property real totalContentWidth: {
        const g = columnGeometries
        if (g.length === 0)
            return 0
        const last = g[g.length - 1]
        return last.x + last.width
    }

    onTotalContentWidthChanged: clampScroll()

    function indexOfColumn(columnId) {
        const cols = backend.columns
        for (let i = 0; i < cols.length; ++i) {
            if (cols[i].id === columnId)
                return i
        }
        return -1
    }

    function maxScrollX() {
        return Math.max(0, tiledRoot.totalContentWidth - stripFlick.width)
    }

    function clampScroll() {
        const maxX = maxScrollX()
        if (stripFlick.contentX > maxX) {
            scrollAnim.stop()
            stripFlick.contentX = maxX
        } else if (stripFlick.contentX < 0) {
            scrollAnim.stop()
            stripFlick.contentX = 0
        }
    }

    function scrollToX(targetX, animate) {
        const clamped = Math.max(0, Math.min(maxScrollX(), targetX))
        if (animate && Math.abs(clamped - stripFlick.contentX) > 0.5) {
            scrollAnim.stop()
            scrollAnim.from = stripFlick.contentX
            scrollAnim.to = clamped
            scrollAnim.start()
        } else {
            scrollAnim.stop()
            stripFlick.contentX = clamped
        }
    }

    function ensureColumnVisible(idx, animate) {
        const geoms = tiledRoot.columnGeometries
        if (idx < 0 || idx >= geoms.length || stripFlick.width <= 0)
            return
        const g = geoms[idx]
        const viewLeft = stripFlick.contentX
        const viewRight = viewLeft + stripFlick.width
        if (g.width >= stripFlick.width || g.x < viewLeft) {
            scrollToX(g.x, animate)
        } else if (g.x + g.width > viewRight) {
            scrollToX(g.x + g.width - stripFlick.width, animate)
        }
    }

    function focusedColumnItem() {
        const idx = indexOfColumn(tiledRoot.effectiveFocusedId)
        return (idx >= 0 && idx < colRepeater.count) ? colRepeater.itemAt(idx) : null
    }

    function flickableRef() { return stripFlick }

    function focusColumn(columnId, animate) {
        const idx = indexOfColumn(columnId)
        if (idx === -1)
            return
        const doAnimate = (animate === undefined) ? true : Boolean(animate)
        if (tiledRoot.effectiveFocusedId !== columnId && hostWindow)
            hostWindow.focusedTaskId = ""
        if (tiledRoot.focusedColumnId !== columnId)
            tiledRoot.requestFocusColumn(columnId)
        ensureColumnVisible(idx, doAnimate)
    }

    function navigateTask(direction) {
        if (!hostWindow) return
        const col = focusedColumnItem()
        if (!col) return
        const idx = indexOfColumn(tiledRoot.effectiveFocusedId)
        if (idx >= 0) ensureColumnVisible(idx, true)
        const tasks = col.tasks || []
        const n = tasks.length
        if (n === 0) return

        const cols = col.taskColumns
        let cur = -1
        if (hostWindow.focusedTaskId !== "") {
            for (let i = 0; i < n; ++i) {
                if (tasks[i] && tasks[i].id === hostWindow.focusedTaskId) {
                    cur = i
                    break
                }
            }
        }

        let next = cur
        if (cur === -1) {
            next = 0
        } else if (direction === "down") {
            if (cols === 2) {
                if (cur + 2 < n) next = cur + 2
                else if (cur % 2 === 1 && cur + 1 < n) next = cur + 1
            } else {
                next = Math.min(n - 1, cur + 1)
            }
        } else if (direction === "up") {
            if (cols === 2) {
                next = cur >= 2 ? cur - 2 : cur
            } else {
                next = Math.max(0, cur - 1)
            }
        } else if (direction === "right") {
            if (cols === 2 && cur % 2 === 0 && cur + 1 < n)
                next = cur + 1
        } else if (direction === "left") {
            if (cols === 2 && cur % 2 === 1)
                next = cur - 1
        }

        if (next >= 0 && next < n && tasks[next] && tasks[next].id) {
            hostWindow.focusedTaskId = tasks[next].id
            col.scrollTaskIntoView(next)
        }
    }

    function openFocusedTask() {
        if (!hostWindow || hostWindow.focusedTaskId === "")
            return
        const col = focusedColumnItem()
        if (!col) return
        const tasks = col.tasks || []
        for (let i = 0; i < tasks.length; ++i) {
            if (tasks[i] && tasks[i].id === hostWindow.focusedTaskId) {
                hostWindow.openTask(hostWindow.focusedTaskId)
                return
            }
        }
    }

    function focusLeft() {
        const cols = backend.columns
        if (!cols || cols.length === 0)
            return
        const idx = indexOfColumn(tiledRoot.effectiveFocusedId)
        const nextIdx = Math.max(0, (idx === -1 ? 0 : idx) - 1)
        focusColumn(cols[nextIdx].id, true)
    }

    function focusRight() {
        const cols = backend.columns
        if (!cols || cols.length === 0)
            return
        const idx = indexOfColumn(tiledRoot.effectiveFocusedId)
        const nextIdx = Math.min(cols.length - 1, (idx === -1 ? 0 : idx) + 1)
        focusColumn(cols[nextIdx].id, true)
    }

    function growFocused() {
        const cid = tiledRoot.effectiveFocusedId
        const idx = indexOfColumn(cid)
        if (idx === -1 || !hostWindow)
            return
        const current = tiledRoot.maximizedColumnId === cid ? 1.0 : hostWindow.tiledFractionFor(cid)
        const presets = tiledRoot.widthPresets
        let next = presets[presets.length - 1]
        for (let i = 0; i < presets.length; ++i) {
            if (presets[i] > current + 0.01) {
                next = presets[i]
                break
            }
        }
        if (Math.abs(next - current) < 0.001)
            return
        if (Math.abs(next - 1.0) < 0.01) {
            hostWindow.saveTiledFraction(cid, Math.abs(current - 1.0) < 0.01 ? 0.5 : current)
            tiledRoot.requestMaximize(cid)
        }
        hostWindow.setTiledFraction(cid, next)
        ensureColumnVisible(idx, true)
    }

    function shrinkFocused() {
        const cid = tiledRoot.effectiveFocusedId
        const idx = indexOfColumn(cid)
        if (idx === -1 || !hostWindow)
            return
        const current = tiledRoot.maximizedColumnId === cid ? 1.0 : hostWindow.tiledFractionFor(cid)
        const presets = tiledRoot.widthPresets
        let next = presets[0]
        for (let i = presets.length - 1; i >= 0; --i) {
            if (presets[i] < current - 0.01) {
                next = presets[i]
                break
            }
        }
        if (Math.abs(next - current) < 0.001)
            return
        if (tiledRoot.maximizedColumnId === cid)
            tiledRoot.requestMaximize("")
        hostWindow.setTiledFraction(cid, next)
        ensureColumnVisible(idx, true)
    }

    function toggleMaximizeColumn(columnId) {
        const idx = indexOfColumn(columnId)
        if (idx === -1 || !hostWindow)
            return
        const currentFraction = hostWindow.tiledFractionFor(columnId)
        const currentlyMax = tiledRoot.maximizedColumnId === columnId || Math.abs(currentFraction - 1.0) < 0.01
        if (currentlyMax) {
            const rawSaved = hostWindow.savedTiledFraction(columnId)
            const restored = (rawSaved !== undefined && rawSaved !== null && rawSaved > 0 && Math.abs(rawSaved - 1.0) >= 0.01)
                ? rawSaved
                : 0.5
            tiledRoot.requestMaximize("")
            hostWindow.setTiledFraction(columnId, restored)
        } else {
            if (tiledRoot.maximizedColumnId !== "" && tiledRoot.maximizedColumnId !== columnId) {
                const prevId = tiledRoot.maximizedColumnId
                const prevSaved = hostWindow.savedTiledFraction(prevId)
                const prevRestored = (prevSaved !== undefined && prevSaved !== null && prevSaved > 0 && Math.abs(prevSaved - 1.0) >= 0.01)
                    ? prevSaved
                    : 0.5
                hostWindow.setTiledFraction(prevId, prevRestored)
            }
            hostWindow.saveTiledFraction(columnId, Math.abs(currentFraction - 1.0) < 0.01 ? 0.5 : currentFraction)
            hostWindow.setTiledFraction(columnId, 1.0)
            tiledRoot.requestMaximize(columnId)
        }
        focusColumn(columnId, true)
    }

    NumberAnimation {
        id: scrollAnim
        target: stripFlick
        property: "contentX"
        duration: 140
        easing.type: Easing.OutCubic
    }

    Flickable {
        id: stripFlick
        objectName: "tiledStrip"
        anchors.fill: parent
        anchors.margins: 12
        clip: true
        flickableDirection: Flickable.HorizontalFlick
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: tiledRoot.totalContentWidth
        contentHeight: height
        ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }

        onDraggingChanged: if (dragging) scrollAnim.stop()
        onFlickingChanged: if (flicking) scrollAnim.stop()
        onWidthChanged: tiledRoot.clampScroll()

        Item {
            id: stripContent
            width: tiledRoot.totalContentWidth
            height: stripFlick.height

            Repeater {
                id: colRepeater
                model: backend.columns
                delegate: BoardColumn {
                    required property var modelData
                    required property int index

                    readonly property var geom: (index >= 0 && index < tiledRoot.columnGeometries.length)
                        ? tiledRoot.columnGeometries[index]
                        : ({ id: "", x: 0, width: tiledRoot.minWindowWidth, fraction: 0.5 })

                    x: geom.x
                    y: 0
                    width: geom.width
                    height: stripContent.height

                    readonly property bool inViewport: stripFlick.width <= 0
                        || ((x + width >= stripFlick.contentX - tiledRoot.overscan)
                            && (x <= stripFlick.contentX + stripFlick.width + tiledRoot.overscan))

                    visible: inViewport
                    modelActive: inViewport
                    multiColumn: true
                    showMaximize: true
                    isMaximized: tiledRoot.maximizedColumnId === modelData.id || Math.abs(geom.fraction - 1.0) < 0.01
                    isFocusedWindow: tiledRoot.effectiveFocusedId === modelData.id

                    column: modelData
                    columnIndex: index
                    hostWindow: tiledRoot.hostWindow
                    addingHere: tiledRoot.addingColumnId === modelData.id

                    onRequestAdd: function(cid) { tiledRoot.requestAdd(cid) }
                    onRequestCancelAdd: tiledRoot.requestCancelAdd()
                    onRequestEditColumn: function(col) { tiledRoot.requestEditColumn(col) }
                    onRequestCreateColumn: tiledRoot.requestCreateColumn()
                    onRequestFocus: function(cid) { tiledRoot.focusColumn(cid, true) }
                    onRequestToggleMaximize: function(cid) { tiledRoot.toggleMaximizeColumn(cid) }
                }
            }
        }
    }

    // Intercept Ctrl+Shift+Wheel above column ListViews (handles vertical, Shift-swapped horizontal, and high-res wheels).
    MouseArea {
        id: wheelOverlay
        anchors.fill: stripFlick
        z: 50
        acceptedButtons: Qt.NoButton
        hoverEnabled: false

        property real wheelAccum: 0

        Timer {
            id: wheelResetTimer
            interval: 250
            onTriggered: wheelOverlay.wheelAccum = 0
        }

        onWheel: function(wheel) {
            if (!((wheel.modifiers & Qt.ControlModifier) && (wheel.modifiers & Qt.ShiftModifier))) {
                wheel.accepted = false
                return
            }
            const dy = wheel.angleDelta.y !== 0 ? wheel.angleDelta.y : wheel.pixelDelta.y * 3
            const dx = wheel.angleDelta.x !== 0 ? wheel.angleDelta.x : wheel.pixelDelta.x * 3
            const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx
            if (delta === 0) {
                wheel.accepted = false
                return
            }
            wheel.accepted = true
            if ((wheelOverlay.wheelAccum > 0 && delta < 0) || (wheelOverlay.wheelAccum < 0 && delta > 0))
                wheelOverlay.wheelAccum = 0
            wheelOverlay.wheelAccum += delta
            wheelResetTimer.restart()
            while (wheelOverlay.wheelAccum <= -120) {
                wheelOverlay.wheelAccum += 120
                tiledRoot.focusRight()
            }
            while (wheelOverlay.wheelAccum >= 120) {
                wheelOverlay.wheelAccum -= 120
                tiledRoot.focusLeft()
            }
        }
    }
}
