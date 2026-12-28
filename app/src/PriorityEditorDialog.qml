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
    readonly property int rowHeight: 44
    readonly property int rowSpacing: 6
    readonly property int maxListHeight: 300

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
            objectName: "priorityList"
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(dlg.maxListHeight, Math.max(80, backend.priorities.length * dlg.rowHeight + Math.max(0, backend.priorities.length - 1) * dlg.rowSpacing))
            clip: true
            spacing: dlg.rowSpacing
            model: backend.priorities
            ScrollBar.vertical: ScrollBar {
                objectName: "priorityListScrollBar"
                policy: ScrollBar.AsNeeded
            }

            delegate: Rectangle {
                id: pRow
                objectName: "priorityRow"
                required property var modelData
                required property int index
                readonly property bool confirming: dlg.confirmingId === modelData.id
                width: ListView.view.width
                height: dlg.rowHeight
                radius: Math.min(6, theme.radius)
                color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))
                border.width: 1
                border.color: pName.activeFocus ? theme.accent : theme.colors.selection

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 10
                    anchors.rightMargin: 6
                    spacing: 8

                    Rectangle {
                        Layout.preferredWidth: 16
                        Layout.preferredHeight: 16
                        Layout.alignment: Qt.AlignVCenter
                        radius: 8
                        color: backend.toneColor(pRow.modelData.tone || "muted", theme.light, theme.colors)
                        border.width: rowDotMouse.containsMouse ? 1.5 : 0
                        border.color: theme.foreground
                        MouseArea {
                            id: rowDotMouse
                            anchors.fill: parent
                            hoverEnabled: true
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
                        objectName: "priorityNameField"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 60
                        Layout.preferredHeight: 32
                        Layout.alignment: Qt.AlignVCenter
                        text: pRow.modelData.name
                        enabled: backend.connected
                        maximumLength: 40
                        font.pixelSize: 14
                        verticalAlignment: TextInput.AlignVCenter
                        leftPadding: 8
                        rightPadding: 8
                        topPadding: 0
                        bottomPadding: 0
                        selectByMouse: true
                        background: Rectangle {
                            radius: Math.min(4, theme.radius)
                            color: pName.activeFocus
                                ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.07))
                                : (pName.hovered
                                    ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.04))
                                    : "transparent")
                        }
                        onEditingFinished: {
                            if (text.trim() !== "" && text.trim() !== pRow.modelData.name)
                                backend.updatePriority(pRow.modelData.id, text.trim(), pRow.modelData.tone)
                        }
                    }

                    ToolButton {
                        objectName: "priorityMoveUpButton"
                        visible: !pRow.confirming
                        text: "↑"
                        enabled: backend.connected && pRow.index > 0
                        implicitWidth: 28
                        implicitHeight: 28
                        Layout.alignment: Qt.AlignVCenter
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: backend.movePriority(pRow.modelData.id, pRow.index - 1)
                    }
                    ToolButton {
                        objectName: "priorityMoveDownButton"
                        visible: !pRow.confirming
                        text: "↓"
                        enabled: backend.connected && pRow.index < backend.priorities.length - 1
                        implicitWidth: 28
                        implicitHeight: 28
                        Layout.alignment: Qt.AlignVCenter
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: backend.movePriority(pRow.modelData.id, pRow.index + 1)
                    }
                    ToolButton {
                        objectName: "priorityDeleteButton"
                        visible: !pRow.confirming
                        text: "×"
                        enabled: backend.connected
                        implicitWidth: 28
                        implicitHeight: 28
                        Layout.alignment: Qt.AlignVCenter
                        padding: 0
                        focusPolicy: Qt.NoFocus
                        onClicked: dlg.confirmingId = pRow.modelData.id
                    }
                    Button {
                        objectName: "priorityConfirmDelete"
                        visible: pRow.confirming
                        text: qsTr("Confirm delete")
                        enabled: backend.connected
                        implicitHeight: 30
                        Layout.alignment: Qt.AlignVCenter
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            dlg.confirmingId = ""
                            backend.deletePriority(pRow.modelData.id, "none")
                        }
                    }
                    Button {
                        objectName: "priorityCancelDelete"
                        visible: pRow.confirming
                        text: qsTr("Cancel")
                        flat: true
                        implicitHeight: 30
                        Layout.alignment: Qt.AlignVCenter
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: dlg.confirmingId = ""
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 10
            spacing: 8

            Rectangle {
                Layout.preferredWidth: 16
                Layout.preferredHeight: 16
                Layout.alignment: Qt.AlignVCenter
                radius: 8
                color: backend.toneColor(dlg.newTone, theme.light, theme.colors)
                border.width: newDotMouse.containsMouse ? 1.5 : 0
                border.color: theme.foreground
                MouseArea {
                    id: newDotMouse
                    objectName: "newPriorityDotMouse"
                    anchors.fill: parent
                    hoverEnabled: true
                    enabled: backend.connected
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
                Layout.alignment: Qt.AlignVCenter
                placeholderText: qsTr("New priority name")
                maximumLength: 40
                onAccepted: addPrioBtn.clicked()
            }

            AccentButton {
                id: addPrioBtn
                Layout.alignment: Qt.AlignVCenter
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
