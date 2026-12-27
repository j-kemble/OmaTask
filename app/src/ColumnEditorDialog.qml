import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    width: Math.min(440, Overlay.overlay ? Overlay.overlay.width - 48 : 440)
    modal: true
    title: editingId === "" ? qsTr("New column") : qsTr("Edit column")
    width: Math.min(420, Overlay.overlay ? Overlay.overlay.width - 48 : 420)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string editingId: ""
    property string selectedTone: "muted"
    property bool confirmingDelete: false
    property string moveTasksTarget: ""

    function openCreate() {
        editingId = ""
        nameField.text = ""
        selectedTone = "muted"
        doneSwitch.checked = false
        wipField.text = ""
        confirmingDelete = false
        open()
        Qt.callLater(function() { nameField.forceActiveFocus() })
    }

    function openEdit(col) {
        editingId = col.id || ""
        nameField.text = col.name || ""
        selectedTone = col.tone || "muted"
        doneSwitch.checked = Boolean(col.done)
        wipField.text = col.wipLimit && Number(col.wipLimit) > 0 ? String(col.wipLimit) : ""
        confirmingDelete = false
        moveTasksTarget = ""
        for (let i = 0; i < backend.columns.length; ++i) {
            if (backend.columns[i].id !== editingId) {
                moveTasksTarget = backend.columns[i].id
                break
            }
        }
        open()
        Qt.callLater(function() { nameField.forceActiveFocus() })
    }

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 380
        spacing: 12
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        TextField {
            id: nameField
            Layout.fillWidth: true
            placeholderText: qsTr("Column name")
            maximumLength: 40
            onAccepted: saveBtn.clicked()
        }

        SafeLabel { text: qsTr("Color"); font.pixelSize: 12; color: theme.colors.muted }

        Flow {
            Layout.fillWidth: true
            spacing: 6
            Repeater {
                model: backend.tones
                delegate: Rectangle {
                    required property string modelData
                    width: 24
                    height: 24
                    radius: 12
                    color: backend.toneColor(modelData, theme.light, theme.colors)
                    border.width: dlg.selectedTone === modelData ? 2.5 : 1
                    border.color: dlg.selectedTone === modelData ? theme.foreground : "transparent"

                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: dlg.selectedTone = modelData
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Switch {
                id: doneSwitch
                text: qsTr("Marks tasks as done")
                focusPolicy: Qt.NoFocus
            }
        }

        TextField {
            id: wipField
            Layout.fillWidth: true
            placeholderText: qsTr("WIP limit (optional)")
            inputMethodHints: Qt.ImhDigitsOnly
        }

        // Delete section for existing columns
        ColumnLayout {
            visible: dlg.editingId !== "" && backend.columns.length > 1
            Layout.fillWidth: true
            spacing: 8

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

            Button {
                visible: !dlg.confirmingDelete
                text: qsTr("Delete column")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: dlg.confirmingDelete = true
            }

            ColumnLayout {
                visible: dlg.confirmingDelete
                Layout.fillWidth: true
                spacing: 6

                SafeLabel {
                    text: qsTr("Move any tasks in this column to:")
                    font.pixelSize: 12
                    color: theme.colors.muted
                }

                ComboBox {
                    id: targetCombo
                    Layout.fillWidth: true
                    Material.roundedScale: theme.radius
                    textRole: "name"
                    valueRole: "id"
                    model: {
                        const out = []
                        for (let i = 0; i < backend.columns.length; ++i)
                            if (backend.columns[i].id !== dlg.editingId) out.push(backend.columns[i])
                        return out
                    }
                    onActivated: dlg.moveTasksTarget = currentValue
                }

                RowLayout {
                    Layout.fillWidth: true
                    Button {
                        text: qsTr("Confirm delete")
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: {
                            var target = targetCombo.currentValue || dlg.moveTasksTarget
                            backend.deleteColumn(dlg.editingId, target)
                            dlg.close()
                        }
                    }
                    Button {
                        text: qsTr("Cancel")
                        flat: true
                        focusPolicy: Qt.NoFocus
                        Material.roundedScale: theme.radius
                        onClicked: dlg.confirmingDelete = false
                    }
                }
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
                onClicked: dlg.close()
            }
            AccentButton {
                id: saveBtn
                text: qsTr("Save")
                enabled: backend.connected && nameField.text.trim() !== ""
                onClicked: {
                    var wip = parseInt(wipField.text.trim(), 10)
                    if (isNaN(wip) || wip <= 0) wip = 0
                    if (dlg.editingId === "")
                        backend.createColumn(nameField.text.trim(), dlg.selectedTone, doneSwitch.checked, wip)
                    else
                        backend.updateColumn(dlg.editingId, nameField.text.trim(), dlg.selectedTone, doneSwitch.checked, wip)
                    dlg.close()
                }
            }
        }
    }
}
