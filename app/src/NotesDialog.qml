import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    width: Math.min(860, Math.max(580, Overlay.overlay ? Overlay.overlay.width * 0.78 : 760))
    height: Math.min(620, Math.max(420, Overlay.overlay ? Overlay.overlay.height * 0.8 : 540))
    modal: true
    padding: 0
    width: Math.min(860, Math.max(580, Overlay.overlay ? Overlay.overlay.width - 80 : 760))
    height: Math.min(620, Math.max(420, Overlay.overlay ? Overlay.overlay.height - 80 : 540))
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string selectedNoteId: ""
    property bool listHidden: false
    property bool confirmingDelete: false
    property string loadedNoteId: ""
    property string titleBase: ""
    property string bodyBase: ""
    property bool programmaticSet: false

    readonly property var orderedNotes: backend.notes.slice().reverse()
    readonly property var currentNote: {
        const _rev = backend.revision
        if (selectedNoteId !== "") {
            const n = backend.noteById(selectedNoteId)
            if (n && n.id) return n
        }
        return orderedNotes.length > 0 ? orderedNotes[0] : null
    }

    Connections {
        target: backend
        function onNoteCreated(noteId) {
            if (dlg.opened) {
                dlg.selectedNoteId = noteId
                dlg.syncEditors(true)
            }
        }
        function onBoardChanged() {
            if (dlg.opened)
                dlg.syncEditors(false)
        }
    }

    function syncEditors(force) {
        var note = currentNote
        if (!note || !note.id) {
            loadedNoteId = ""
            return
        }
        if (force || loadedNoteId !== note.id) {
            programmaticSet = true
            loadedNoteId = note.id
            selectedNoteId = note.id
            titleBase = note.title || ""
            bodyBase = note.body || ""
            noteTitleField.text = titleBase
            noteBodyArea.text = bodyBase
            confirmingDelete = false
            programmaticSet = false
        } else {
            // Update editor only if user isn't actively editing different text.
            if (noteTitleField.text === titleBase && (note.title || "") !== titleBase) {
                programmaticSet = true
                titleBase = note.title || ""
                noteTitleField.text = titleBase
                programmaticSet = false
            }
            if (noteBodyArea.text === bodyBase && (note.body || "") !== bodyBase) {
                programmaticSet = true
                bodyBase = note.body || ""
                noteBodyArea.text = bodyBase
                programmaticSet = false
            }
        }
    }

    function flushNoteSave() {
        if (!currentNote || !currentNote.id || !backend.connected)
            return
        if (noteTitleField.text !== titleBase) {
            const oldT = titleBase
            const newT = noteTitleField.text
            titleBase = newT
            backend.updateNote(currentNote.id, newT, null, { title: oldT })
        }
        if (noteBodyArea.text !== bodyBase) {
            const oldB = bodyBase
            const newB = noteBodyArea.text
            bodyBase = newB
            backend.updateNote(currentNote.id, null, newB, { body: oldB })
        }
    }

    Timer {
        id: autosaveTimer
        interval: 600
        repeat: false
        onTriggered: dlg.flushNoteSave()
    }

    onOpened: syncEditors(true)
    onAboutToHide: {
        autosaveTimer.stop()
        flushNoteSave()
    }

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: Item {
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

        // Top bar
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: 10
            spacing: 8

            ToolButton {
                text: dlg.listHidden ? "☰" : "◧"
                implicitWidth: 30
                implicitHeight: 30
                focusPolicy: Qt.NoFocus
                onClicked: dlg.listHidden = !dlg.listHidden
            }
            SafeLabel {
                Layout.fillWidth: true
                text: qsTr("Notes")
                font.pixelSize: 16
                font.bold: true
            }
            AccentButton {
                text: qsTr("New note")
                enabled: backend.connected
                onClicked: {
                    dlg.flushNoteSave()
                    backend.createNote("", "")
                }
            }
            ToolButton {
                text: "✕"
                implicitWidth: 30
                implicitHeight: 30
                focusPolicy: Qt.NoFocus
                onClicked: dlg.close()
            }
        }

        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            // Left note list
            Rectangle {
                visible: !dlg.listHidden
                Layout.preferredWidth: 230
                Layout.fillHeight: true
                color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.02))

                ListView {
                    anchors.fill: parent
                    anchors.margins: 8
                    clip: true
                    spacing: 4
                    model: dlg.orderedNotes
                    ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                    delegate: Rectangle {
                        id: nRow
                        required property var modelData
                        readonly property bool sel: dlg.currentNote && dlg.currentNote.id === modelData.id
                        width: ListView.view.width
                        height: 50
                        radius: Math.min(6, theme.radius)
                        color: sel ? theme.colors.selection : "transparent"
                        border.width: backend.highlightedIds.indexOf(modelData.id) !== -1 ? 1.5 : 0
                        border.color: theme.accent

                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 8
                            spacing: 2

                            SafeLabel {
                                Layout.fillWidth: true
                                text: backend.noteLabel(nRow.modelData)
                                font.pixelSize: 13
                                font.bold: nRow.sel
                                elide: Text.ElideRight
                            }
                            SafeLabel {
                                Layout.fillWidth: true
                                text: {
                                    const _lang = translator.language
                                    return nRow.modelData.id + " · " + backend.formatAgo(nRow.modelData.updatedAt || "")
                                }
                                font.pixelSize: 11
                                color: theme.colors.muted
                                elide: Text.ElideRight
                            }
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                dlg.flushNoteSave()
                                dlg.selectedNoteId = nRow.modelData.id
                                dlg.syncEditors(true)
                            }
                        }
                    }
                }
            }

            Rectangle {
                visible: !dlg.listHidden
                Layout.fillHeight: true
                Layout.preferredWidth: 1
                color: theme.colors.selection
            }

            // Right note editor
            Item {
                Layout.fillWidth: true
                Layout.fillHeight: true

                ColumnLayout {
                    visible: dlg.currentNote !== null
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 10

                    TextField {
                        id: noteTitleField
                        Layout.fillWidth: true
                        placeholderText: qsTr("Title")
                        font.pixelSize: 18
                        font.bold: true
                        maximumLength: 200
                        enabled: backend.connected
                        onTextChanged: if (!dlg.programmaticSet) autosaveTimer.restart()
                    }

                    ScrollView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        TextArea {
                            id: noteBodyArea
                            wrapMode: TextArea.Wrap
                            placeholderText: qsTr("Write a note")
                            enabled: backend.connected
                            onTextChanged: if (!dlg.programmaticSet) autosaveTimer.restart()
                        }
                    }

                    Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Button {
                            text: dlg.currentNote ? (dlg.currentNote.id || "") : ""
                            flat: true
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: if (dlg.currentNote) backend.copyToClipboard(dlg.currentNote.id)
                        }

                        SafeLabel {
                            Layout.fillWidth: true
                            text: {
                                const _lang = translator.language
                                return dlg.currentNote
                                    ? qsTr("Edited %1 by %2")
                                          .arg(backend.formatAgo(dlg.currentNote.updatedAt || ""))
                                          .arg(dlg.currentNote.updatedBy ? dlg.currentNote.updatedBy.name : "")
                                    : ""
                            }
                            font.pixelSize: 11
                            color: theme.colors.muted
                            elide: Text.ElideRight
                        }

                        Button {
                            visible: !dlg.confirmingDelete
                            text: qsTr("Delete")
                            flat: true
                            enabled: backend.connected
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: dlg.confirmingDelete = true
                        }
                        Button {
                            visible: dlg.confirmingDelete
                            text: qsTr("Delete forever")
                            enabled: backend.connected
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: {
                                if (dlg.currentNote) {
                                    const id = dlg.currentNote.id
                                    dlg.confirmingDelete = false
                                    dlg.selectedNoteId = ""
                                    backend.deleteNote(id)
                                }
                            }
                        }
                        Button {
                            visible: dlg.confirmingDelete
                            text: qsTr("Cancel")
                            flat: true
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: dlg.confirmingDelete = false
                        }
                    }
                }

                SafeLabel {
                    anchors.centerIn: parent
                    visible: dlg.currentNote === null
                    text: qsTr("No notes yet")
                    color: theme.colors.muted
                    font.pixelSize: 14
                }
            }
        }
        }
    }
}
