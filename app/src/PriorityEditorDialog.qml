import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    title: qsTr("Priorities")
    width: Math.min(480, Overlay.overlay ? Overlay.overlay.width - 48 : 480)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string newTone: "accent"
    // The priority whose deletion waits for a second click. It also leaves every task that has it.
    property string confirmingId: ""

    onOpened: confirmingId = ""

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 440
        spacing: 12
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        SafeLabel {
            text: qsTr("Highest priority first")
            font.pixelSize: 12
            color: theme.colors.muted
        }

        ListView {
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(280, Math.max(80, backend.priorities.length * 46))
            clip: true
            spacing: 6
            model: backend.priorities

            delegate: Rectangle {
                id: pRow
                required property var modelData
                required property int index
                readonly property bool confirming: dlg.confirmingId === modelData.id
                width: ListView.view.width
                height: 40
                radius: Math.min(6, theme.radius)
                color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))
                border.width: 1
                border.color: theme.colors.selection

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 8
                    anchors.rightMargin: 6
                    spacing: 6

                    Rectangle {
                        Layout.preferredWidth: 14
                        Layout.preferredHeight: 14
                        radius: 7
                        color: backend.toneColor(pRow.modelData.tone || "muted", theme.light, theme.colors)
                        MouseArea {
                            anchors.fill: parent
                            enabled: backend.connected
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                var tones = backend.tones
                                var nextIdx = (tones.indexOf(pRow.modelData.tone) + 1) % tones.length
                                backend.updatePriority(pRow.modelData.id, pRow.modelData.name, tones[nextIdx])
                            }
                        }
                    }

                    TextField {
                        id: pName
                        Layout.fillWidth: true
                        text: pRow.modelData.name
                        enabled: backend.connected
                        maximumLength: 40
                        onEditingFinished: {
                            if (text.trim() !== "" && text.trim() !== pRow.modelData.name)
                                backend.updatePriority(pRow.modelData.id, text.trim(), pRow.modelData.tone)
                        }
                    }

                    ToolButton {
                        visible: !pRow.confirming
                        text: "↑"
                        enabled: backend.connected && pRow.index > 0
                        implicitWidth: 26
                        implicitHeight: 26
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: backend.movePriority(pRow.modelData.id, pRow.index - 1)
                    }
                    ToolButton {
                        visible: !pRow.confirming
                        text: "↓"
                        enabled: backend.connected && pRow.index < backend.priorities.length - 1
                        implicitWidth: 26
                        implicitHeight: 26
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: backend.movePriority(pRow.modelData.id, pRow.index + 1)
                    }
                    ToolButton {
                        visible: !pRow.confirming
                        text: "×"
                        enabled: backend.connected
                        implicitWidth: 26
                        implicitHeight: 26
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: dlg.confirmingId = pRow.modelData.id
                    }
                    Button {
                        visible: pRow.confirming
                        text: qsTr("Confirm delete")
                        enabled: backend.connected
                        implicitHeight: 34
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            dlg.confirmingId = ""
                            backend.deletePriority(pRow.modelData.id, "none")
                        }
                    }
                    Button {
                        visible: pRow.confirming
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

        RowLayout {
            Layout.fillWidth: true
            spacing: 8

            Rectangle {
                Layout.preferredWidth: 20
                Layout.preferredHeight: 20
                radius: 10
                color: backend.toneColor(dlg.newTone, theme.light, theme.colors)
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        var tones = backend.tones
                        dlg.newTone = tones[(tones.indexOf(dlg.newTone) + 1) % tones.length]
                    }
                }
            }

            TextField {
                id: addPrioField
                Layout.fillWidth: true
                placeholderText: qsTr("New priority name")
                maximumLength: 40
                onAccepted: addPrioBtn.clicked()
            }

            AccentButton {
                id: addPrioBtn
                text: qsTr("Add")
                enabled: backend.connected && addPrioField.text.trim() !== "" && backend.priorities.length < 12
                onClicked: {
                    backend.createPriority(addPrioField.text.trim(), dlg.newTone)
                    addPrioField.text = ""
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
