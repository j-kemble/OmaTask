import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Item {
    id: archiveRoot

    required property var hostWindow
    readonly property var items: {
        const _rev = backend.revision
        return backend.archivedTasks(
            hostWindow.searchQuery,
            hostWindow.filterProjectId,
            hostWindow.filterAssignee,
            hostWindow.filterPriorities,
            hostWindow.filterLabels
        )
    }

    ListView {
        anchors.fill: parent
        anchors.margins: 16
        clip: true
        spacing: 8
        model: archiveRoot.items
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        delegate: Rectangle {
            id: row
            required property var modelData
            width: ListView.view.width
            implicitHeight: 48
            radius: Math.min(6, theme.radius)
            color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))
            border.width: 1
            border.color: hostWindow.openTaskId === modelData.id ? theme.accent : theme.colors.selection

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 10
                spacing: 10

                MouseArea {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: hostWindow.openTask(row.modelData.id)

                    RowLayout {
                        anchors.fill: parent
                        spacing: 10

                        SafeLabel {
                            text: row.modelData.id || ""
                            font.pixelSize: 12
                            color: theme.colors.muted
                        }
                        SafeLabel {
                            Layout.fillWidth: true
                            text: row.modelData.title || ""
                            font.pixelSize: 13
                            elide: Text.ElideRight
                        }
                        SafeLabel {
                            text: {
                                const _lang = translator.language
                                return row.modelData.archivedAt ? backend.formatAgo(row.modelData.archivedAt) : ""
                            }
                            font.pixelSize: 11
                            color: theme.colors.muted
                        }
                    }
                }

                Button {
                    text: qsTr("Restore")
                    flat: true
                    enabled: backend.connected
                    focusPolicy: Qt.NoFocus
                    Material.roundedScale: theme.radius
                    onClicked: backend.restoreTasks([row.modelData.id])
                }

                Button {
                    text: qsTr("Delete")
                    flat: true
                    enabled: backend.connected
                    focusPolicy: Qt.NoFocus
                    Material.roundedScale: theme.radius
                    onClicked: backend.deleteTasks([row.modelData.id])
                }
            }
        }
    }

    SafeLabel {
        anchors.centerIn: parent
        visible: archiveRoot.items.length === 0
        text: qsTr("No archived tasks")
        color: theme.colors.muted
        font.pixelSize: 14
    }
}
