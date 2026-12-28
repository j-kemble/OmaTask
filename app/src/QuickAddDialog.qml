import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    title: qsTr("New task")
    width: Math.min(480, Overlay.overlay ? Overlay.overlay.width - 48 : 480)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string defaultColumnId: ""
    property string defaultProjectId: ""
    property string pickedDueDate: ""

    // The task that is being saved, and why the last try failed. The text stays until it is saved.
    property int createToken: 0
    property string saveError: ""
    readonly property bool saving: createToken !== 0
    readonly property bool holdsText: saving || saveError !== ""
                                      || titleInput.text.trim() !== "" || descInput.text !== ""

    function openWith(columnId, projectId) {
        // A task that is not saved yet comes back, and does not make way for an empty form.
        if (!holdsText) {
            defaultColumnId = columnId || (backend.columns.length > 0 ? backend.columns[0].id : "")
            defaultProjectId = projectId || ""
            clear()
            colCombo.pick(defaultColumnId)
            prioCombo.pick("none")
            projCombo.pick(defaultProjectId)
        }
        open()
        Qt.callLater(function() { titleInput.forceActiveFocus() })
    }

    function clear() {
        saveError = ""
        pickedDueDate = ""
        titleInput.text = ""
        descInput.text = ""
    }

    function create() {
        if (!createBtn.enabled)
            return
        saveError = ""
        createToken = backend.createTask(
            titleInput.text.trim(),
            colCombo.currentValue || defaultColumnId,
            descInput.text,
            prioCombo.currentValue || "none",
            projCombo.currentValue || "",
            pickedDueDate,
            [],
            "top"
        )
    }

    Connections {
        target: backend
        function onTaskCreateFinished(token, ok, message) {
            if (!dlg.saving || token !== dlg.createToken)
                return
            dlg.createToken = 0
            if (ok) {
                dlg.clear()
                dlg.close()
            } else {
                dlg.saveError = message
                dlg.open()
            }
        }
    }

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 440
        spacing: 10
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        TextField {
            id: titleInput
            objectName: "quickAddTitle"
            Layout.fillWidth: true
            placeholderText: qsTr("Task title")
            maximumLength: 300
            readOnly: dlg.saving
            onAccepted: dlg.create()
        }

        ScrollView {
            Layout.fillWidth: true
            Layout.preferredHeight: 84
            TextArea {
                id: descInput
                objectName: "quickAddDescription"
                readOnly: dlg.saving
                wrapMode: TextArea.Wrap
                placeholderText: qsTr("Description (optional)")
            }
        }

        GridLayout {
            Layout.fillWidth: true
            enabled: !dlg.saving
            columns: 2
            rowSpacing: 8
            columnSpacing: 10

            SafeLabel { text: qsTr("Column"); font.pixelSize: 12; color: theme.colors.muted }
            SafeComboBox {
                id: colCombo
                Layout.fillWidth: true
                Material.roundedScale: theme.radius
                model: backend.columns
                textRole: "name"
                valueRole: "id"
            }

            SafeLabel { text: qsTr("Priority"); font.pixelSize: 12; color: theme.colors.muted }
            SafeComboBox {
                id: prioCombo
                Layout.fillWidth: true
                Material.roundedScale: theme.radius
                textRole: "name"
                valueRole: "id"
                model: {
                    const out = [{ id: "none", name: qsTr("No priority") }]
                    for (let i = 0; i < backend.priorities.length; ++i)
                        out.push(backend.priorities[i])
                    return out
                }
            }

            SafeLabel { text: qsTr("Project"); font.pixelSize: 12; color: theme.colors.muted }
            SafeComboBox {
                id: projCombo
                Layout.fillWidth: true
                Material.roundedScale: theme.radius
                textRole: "name"
                valueRole: "id"
                model: {
                    const out = [{ id: "", name: qsTr("No project") }]
                    for (let i = 0; i < backend.projects.length; ++i)
                        out.push(backend.projects[i])
                    return out
                }
            }

            SafeLabel { text: qsTr("Due date"); font.pixelSize: 12; color: theme.colors.muted }
            Button {
                id: qaDueBtn
                Layout.fillWidth: true
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                text: dlg.pickedDueDate !== "" ? backend.formatDueDate(dlg.pickedDueDate) : qsTr("No due date")
                onClicked: qaDuePicker.open()

                DueDatePicker {
                    id: qaDuePicker
                    y: qaDueBtn.height
                    selectedDate: dlg.pickedDueDate
                    onDatePicked: function(dateStr) { dlg.pickedDueDate = dateStr }
                }
            }
        }

        SafeLabel {
            objectName: "quickAddError"
            visible: dlg.saveError !== ""
            Layout.fillWidth: true
            text: qsTr("Not saved: %1").arg(dlg.saveError)
            color: theme.colors.red
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }

        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            Button {
                text: qsTr("Cancel")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: {
                    // One that is being saved only goes out of sight, and comes back if that fails.
                    if (!dlg.saving) dlg.clear()
                    dlg.close()
                }
            }
            AccentButton {
                id: createBtn
                objectName: "quickAddCreate"
                text: qsTr("Create")
                enabled: backend.connected && !dlg.saving && titleInput.text.trim() !== ""
                onClicked: dlg.create()
            }
        }
    }
}
