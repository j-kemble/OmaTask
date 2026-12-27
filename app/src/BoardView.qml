import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Item {
    id: boardRoot

    required property var hostWindow
    property string addingColumnId: ""

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()

    function flickableRef() { return hScroll }

    Flickable {
        id: hScroll
        anchors.fill: parent
        anchors.margins: 12
        contentWidth: colRow.implicitWidth
        contentHeight: height
        flickableDirection: Flickable.HorizontalFlick
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }

        RowLayout {
            id: colRow
            height: hScroll.height
            spacing: 12

            Repeater {
                model: backend.columns
                delegate: BoardColumn {
                    required property var modelData
                    required property int index
                    Layout.preferredWidth: 300
                    Layout.fillHeight: true
                    column: modelData
                    columnIndex: index
                    tasks: {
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
                visible: backend.connected && backend.columns.length < 12
                Layout.preferredWidth: 220
                Layout.alignment: Qt.AlignTop
                Layout.preferredHeight: 48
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
}
