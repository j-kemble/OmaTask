import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    title: qsTr("Projects")
    width: Math.min(500, Overlay.overlay ? Overlay.overlay.width - 48 : 500)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string editingId: ""
    // The project whose deletion waits for a second click. It also leaves every task that has it.
    property string confirmingId: ""

    onOpened: {
        confirmingId = ""
        editingId = ""
        projNameField.text = ""
        projPathField.text = ""
    }

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 460
        spacing: 12
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        ListView {
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(260, Math.max(60, backend.projects.length * 46))
            clip: true
            spacing: 6
            model: backend.projects

            delegate: Rectangle {
                id: projRow
                required property var modelData
                readonly property bool confirming: dlg.confirmingId === modelData.id
                width: ListView.view.width
                height: 42
                radius: Math.min(6, theme.radius)
                color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))
                border.width: 1
                border.color: theme.colors.selection

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 10
                    anchors.rightMargin: 6
                    spacing: 8

                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        SafeLabel {
                            Layout.fillWidth: true
                            text: projRow.modelData.name || ""
                            font.bold: true
                            font.pixelSize: 13
                            elide: Text.ElideRight
                        }
                        SafeLabel {
                            visible: Boolean(projRow.modelData.path)
                            Layout.fillWidth: true
                            text: projRow.modelData.path || ""
                            font.pixelSize: 11
                            color: theme.colors.muted
                            elide: Text.ElideMiddle
                        }
                    }

                    ToolButton {
                        visible: !projRow.confirming
                        text: "✎"
                        enabled: backend.connected
                        implicitWidth: 26
                        implicitHeight: 26
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: {
                            dlg.editingId = projRow.modelData.id
                            projNameField.text = projRow.modelData.name || ""
                            projPathField.text = projRow.modelData.path || ""
                            projNameField.forceActiveFocus()
                        }
                    }

                    ToolButton {
                        visible: !projRow.confirming
                        text: "×"
                        enabled: backend.connected
                        implicitWidth: 26
                        implicitHeight: 26
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: dlg.confirmingId = projRow.modelData.id
                    }
                    Button {
                        visible: projRow.confirming
                        text: qsTr("Confirm delete")
                        enabled: backend.connected
                        implicitHeight: 34
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            dlg.confirmingId = ""
                            if (dlg.editingId === projRow.modelData.id) {
                                dlg.editingId = ""
                                projNameField.text = ""
                                projPathField.text = ""
                            }
                            backend.deleteProject(projRow.modelData.id)
                        }
                    }
                    Button {
                        visible: projRow.confirming
                        text: qsTr("Cancel")
                        flat: true
                        implicitHeight: 34
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: dlg.confirmingId = ""
                    }
                }
            }
        }

        SafeLabel {
            visible: backend.projects.length === 0
            text: qsTr("No projects yet")
            color: theme.colors.muted
            font.pixelSize: 12
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 6

            TextField {
                id: projNameField
                Layout.fillWidth: true
                placeholderText: qsTr("Project name")
                maximumLength: 100
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                TextField {
                    id: projPathField
                    Layout.fillWidth: true
                    placeholderText: qsTr("Folder path (optional)")
                }
                Button {
                    visible: dlg.editingId !== ""
                    text: qsTr("Cancel")
                    flat: true
                    focusPolicy: Qt.NoFocus
                    Material.roundedScale: theme.radius
                    onClicked: {
                        dlg.editingId = ""
                        projNameField.text = ""
                        projPathField.text = ""
                    }
                }
                AccentButton {
                    text: dlg.editingId === "" ? qsTr("Add") : qsTr("Save")
                    enabled: backend.connected && projNameField.text.trim() !== ""
                    onClicked: {
                        if (dlg.editingId === "")
                            backend.createProject(projNameField.text.trim(), projPathField.text.trim())
                        else
                            backend.updateProject(dlg.editingId, projNameField.text.trim(), projPathField.text.trim())
                        dlg.editingId = ""
                        projNameField.text = ""
                        projPathField.text = ""
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            Button {
                text: qsTr("Done")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: dlg.close()
            }
        }
    }
}
