import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    width: Math.min(480, Overlay.overlay ? Overlay.overlay.width - 48 : 480)
    modal: true
    title: qsTr("New task")
    width: Math.min(440, Overlay.overlay ? Overlay.overlay.width - 48 : 440)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string defaultColumnId: ""
    property string defaultProjectId: ""
    property string pickedDueDate: ""

    function openWith(columnId, projectId) {
        defaultColumnId = columnId || (backend.columns.length > 0 ? backend.columns[0].id : "")
        defaultProjectId = projectId || ""
        pickedDueDate = ""
        titleInput.text = ""
        descInput.text = ""
        open()
        Qt.callLater(function() {
            for (let i = 0; i < backend.columns.length; ++i) {
                if (backend.columns[i].id === defaultColumnId) {
                    colCombo.currentIndex = i
                    break
                }
            }
            prioCombo.currentIndex = 0
            projCombo.currentIndex = 0
            if (defaultProjectId !== "") {
                for (let j = 0; j < backend.projects.length; ++j) {
                    if (backend.projects[j].id === defaultProjectId) {
                        projCombo.currentIndex = j + 1
                        break
                    }
                }
            }
            titleInput.forceActiveFocus()
        })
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
            onAccepted: createBtn.clicked()
        }

        ScrollView {
            Layout.fillWidth: true
            Layout.preferredHeight: 84
            TextArea {
                id: descInput
                wrapMode: TextArea.Wrap
                placeholderText: qsTr("Description (optional)")
            }
        }

        GridLayout {
            Layout.fillWidth: true
            columns: 2
            rowSpacing: 8
            columnSpacing: 10

            SafeLabel { text: qsTr("Column"); font.pixelSize: 12; color: theme.colors.muted }
            ComboBox {
                id: colCombo
                Layout.fillWidth: true
                Material.roundedScale: theme.radius
                model: backend.columns
                textRole: "name"
                valueRole: "id"
            }

            SafeLabel { text: qsTr("Priority"); font.pixelSize: 12; color: theme.colors.muted }
            ComboBox {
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
            ComboBox {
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
                id: createBtn
                objectName: "quickAddCreate"
                text: qsTr("Create")
                enabled: backend.connected && titleInput.text.trim() !== ""
                onClicked: {
                    backend.createTask(
                        titleInput.text.trim(),
                        colCombo.currentValue || dlg.defaultColumnId,
                        descInput.text,
                        prioCombo.currentValue || "none",
                        projCombo.currentValue || "",
                        dlg.pickedDueDate,
                        [],
                        "top"
                    )
                    dlg.close()
                }
            }
        }
    }
}
