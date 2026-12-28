import QtQuick
import QtQuick.Controls

Item {
    id: boardRoot
    objectName: "boardView"

    required property var hostWindow
    property string addingColumnId: ""

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()

    readonly property real columnWidth: 300
    readonly property real columnGap: 12
    readonly property real addCardWidth: 220
    readonly property real overscan: 120
    readonly property bool showAddCard: backend.connected && backend.columns.length < 12
    readonly property real totalContentWidth: {
        const n = backend.columns.length
        const colsW = n > 0 ? (n * columnWidth + (n - 1) * columnGap) : 0
        if (!showAddCard) return colsW
        return colsW > 0 ? (colsW + columnGap + addCardWidth) : addCardWidth
    }

    onTotalContentWidthChanged: clampScroll()

    function clampScroll() {
        const maxX = Math.max(0, boardRoot.totalContentWidth - hScroll.width)
        if (hScroll.contentX > maxX)
            hScroll.contentX = maxX
        else if (hScroll.contentX < 0)
            hScroll.contentX = 0
    }

    function flickableRef() { return hScroll }

    Flickable {
        id: hScroll
        objectName: "boardStrip"
        anchors.fill: parent
        anchors.margins: 12
        contentWidth: boardRoot.totalContentWidth
        contentHeight: height
        flickableDirection: Flickable.HorizontalFlick
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }

        onWidthChanged: boardRoot.clampScroll()

        Item {
            id: stripContent
            width: boardRoot.totalContentWidth
            height: hScroll.height

            Repeater {
                model: backend.columns
                delegate: BoardColumn {
                    required property var modelData
                    required property int index

                    x: index * (boardRoot.columnWidth + boardRoot.columnGap)
                    y: 0
                    width: boardRoot.columnWidth
                    height: stripContent.height

                    readonly property bool inViewport: hScroll.width <= 0
                        || ((x + width >= hScroll.contentX - boardRoot.overscan)
                            && (x <= hScroll.contentX + hScroll.width + boardRoot.overscan))

                    visible: inViewport
                    modelActive: inViewport
                    multiColumn: false
                    column: modelData
                    columnIndex: index
                    hostWindow: boardRoot.hostWindow
                    addingHere: boardRoot.addingColumnId === modelData.id
                    onRequestAdd: function(cid) { boardRoot.requestAdd(cid) }
                    onRequestCancelAdd: boardRoot.requestCancelAdd()
                    onRequestEditColumn: function(col) { boardRoot.requestEditColumn(col) }
                    onRequestCreateColumn: boardRoot.requestCreateColumn()
                }
            }

            // Add column card
            Rectangle {
                x: backend.columns.length > 0 ? backend.columns.length * (boardRoot.columnWidth + boardRoot.columnGap) : 0
                y: 0
                width: boardRoot.addCardWidth
                height: 48
                visible: boardRoot.showAddCard
                    && (hScroll.width <= 0
                        || ((x + width >= hScroll.contentX - boardRoot.overscan)
                            && (x <= hScroll.contentX + hScroll.width + boardRoot.overscan)))
                radius: Math.min(8, Math.max(2, theme.radius))
                color: addColMouse.containsMouse ? theme.colors.selection : "transparent"
                border.color: theme.colors.selection
                border.width: 1

                SafeLabel {
                    anchors.centerIn: parent
                    text: qsTr("+ Add column")
                    color: theme.colors.muted
                    font.pixelSize: 13
                }

                MouseArea {
                    id: addColMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: boardRoot.requestCreateColumn()
                }
            }
        }
    }

    // Intercept Ctrl+Shift+Wheel above column ListViews (handles vertical, Shift-swapped horizontal, and high-res wheels).
    MouseArea {
        anchors.fill: hScroll
        z: 50
        acceptedButtons: Qt.NoButton
        hoverEnabled: false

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
            const maxX = Math.max(0, boardRoot.totalContentWidth - hScroll.width)
            const step = -delta * 1.5
            hScroll.contentX = Math.max(0, Math.min(maxX, hScroll.contentX + step))
        }
    }
}
