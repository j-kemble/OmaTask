import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    padding: 0
    topPadding: 0
    bottomPadding: 0
    leftPadding: 0
    rightPadding: 0
    header: null
    footer: null
    width: Math.min(860, Math.max(580, Overlay.overlay ? Overlay.overlay.width - 80 : 760))
    height: Math.min(620, Math.max(420, Overlay.overlay ? Overlay.overlay.height - 80 : 540))
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    property string selectedNoteId: ""
    property bool listHidden: false
    property bool confirmingDelete: false
    // The note in the editors. It is not always `currentNote`, which changes first.
    property string loadedNoteId: ""
    property string loadedKey: ""
    property bool programmaticSet: false
    // For each editor: the saved text it started from, the text that was put into it, and how the
    // editor gave that back. Some characters come back changed, and that is not an edit.
    property var bases: ({ title: "", body: "" })
    property var given: ({ title: "", body: "" })
    property var shown: ({ title: "", body: "" })

    readonly property string saveError: {
        const _count = backend.unsavedCount
        return backend.draft("note", loadedNoteId, "title").error
            || backend.draft("note", loadedNoteId, "body").error || ""
    }

    readonly property var orderedNotes: backend.notes.slice().reverse()
    readonly property var currentNote: {
        const _rev = backend.revision
        return findNote()
    }

    function findNote() {
        if (selectedNoteId !== "") {
            const selected = backend.noteById(selectedNoteId)
            if (selected && selected.id) return selected
        }
        const notes = backend.notes
        return notes.length > 0 ? notes[notes.length - 1] : null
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
        function onDraftSaved(kind, id, field, saved) {
            if (kind === "note" && id === dlg.loadedNoteId)
                dlg.bases[field] = saved
        }
        function onDraftDiscarded(kind, id, field) {
            if (kind === "note" && id === dlg.loadedNoteId)
                dlg.loadField(field)
        }
    }

    function editorOf(field) {
        return field === "title" ? noteTitleField : noteBodyArea
    }

    // Shows the draft of a field when there is one, and else what is saved.
    function loadField(field) {
        const draft = backend.draft("note", loadedNoteId, field)
        const drafted = draft.text !== undefined
        const editor = editorOf(field)
        bases[field] = drafted ? draft.base : (backend.noteById(loadedNoteId)[field] || "")
        given[field] = drafted ? draft.text : bases[field]
        programmaticSet = true
        editor.text = given[field]
        programmaticSet = false
        shown[field] = editor.text
    }

    // Each keystroke goes to the backend, so nothing typed depends on this dialog or on a save.
    function edited(field) {
        if (programmaticSet || loadedNoteId === "")
            return
        const text = editorOf(field).text
        backend.stashDraft("note", loadedNoteId, field, text === shown[field] ? given[field] : text, bases[field])
        autosaveTimer.restart()
    }

    function syncEditors(force) {
        // Not `currentNote`: a handler can run before that follows a new board.
        const note = findNote()
        if (!note || !note.id) {
            loadedNoteId = ""
            loadedKey = ""
            return
        }
        const key = backend.itemKey("note", note.id)
        if (force || loadedKey !== key) {
            flushNoteSave()
            loadedKey = key
            loadedNoteId = note.id
            selectedNoteId = note.id
            confirmingDelete = false
            loadField("title")
            loadField("body")
            return
        }
        // Without a draft, the editor has the text it was given, and follows the board.
        for (const field of ["title", "body"]) {
            if (backend.draft("note", loadedNoteId, field).text === undefined && (note[field] || "") !== bases[field])
                loadField(field)
        }
    }

    // Saves what was typed in the loaded note. It stays a draft until the service has it.
    function flushNoteSave() {
        autosaveTimer.stop()
        // The backend asks what to do with text for a note that someone deleted.
        if (loadedNoteId === "" || !backend.noteById(loadedNoteId).id)
            return
        for (const field of ["title", "body"]) {
            const draft = backend.draft("note", loadedNoteId, field)
            if (draft.text !== undefined)
                backend.saveDraft("note", loadedNoteId, field, draft.text, draft.base)
        }
    }

    Timer {
        id: autosaveTimer
        interval: 600
        repeat: false
        onTriggered: dlg.flushNoteSave()
    }

    onOpened: syncEditors(true)
    onAboutToHide: flushNoteSave()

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
            anchors.margins: 1
            spacing: 0

        // Top bar
        Rectangle {
            id: notesHeader
            objectName: "notesHeader"
            Layout.fillWidth: true
            Layout.preferredHeight: 52
            color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.03))

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                spacing: 10

                Button {
                    id: sidebarToggleBtn
                    objectName: "notesSidebarToggle"
                    implicitWidth: 32
                    implicitHeight: 32
                    padding: 0
                    leftPadding: 0
                    rightPadding: 0
                    topPadding: 0
                    bottomPadding: 0
                    topInset: 0
                    bottomInset: 0
                    leftInset: 0
                    rightInset: 0
                    focusPolicy: Qt.NoFocus
                    Layout.alignment: Qt.AlignVCenter
                    Material.roundedScale: theme.radius
                    ToolTip.visible: hovered
                    ToolTip.text: dlg.listHidden ? qsTr("Show notes list") : qsTr("Hide notes list")
                    onClicked: dlg.listHidden = !dlg.listHidden

                    background: Rectangle {
                        radius: Math.min(6, theme.radius)
                        border.width: 1
                        border.color: theme.colors.selection
                        color: sidebarToggleBtn.down
                            ? theme.colors.selection
                            : (sidebarToggleBtn.hovered
                                ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.08))
                                : "transparent")
                    }

                    contentItem: Item {
                        Rectangle {
                            objectName: "notesSidebarIcon"
                            anchors.centerIn: parent
                            width: 14
                            height: 12
                            radius: 2
                            color: "transparent"
                            border.width: 1.5
                            border.color: theme.foreground

                            Rectangle {
                                anchors.left: parent.left
                                anchors.top: parent.top
                                anchors.bottom: parent.bottom
                                anchors.margins: 1
                                width: 4
                                color: dlg.listHidden
                                    ? "transparent"
                                    : Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.45)
                            }
                            Rectangle {
                                anchors.left: parent.left
                                anchors.leftMargin: 5
                                anchors.top: parent.top
                                anchors.bottom: parent.bottom
                                width: 1
                                color: theme.foreground
                            }
                        }
                    }
                }

                SafeLabel {
                    objectName: "notesTitleLabel"
                    text: qsTr("Notes")
                    font.pixelSize: 15
                    font.bold: true
                    Layout.alignment: Qt.AlignVCenter
                }

                Rectangle {
                    objectName: "notesCountBadge"
                    implicitWidth: noteCountLbl.implicitWidth + 12
                    implicitHeight: 20
                    radius: Math.min(10, Math.max(4, theme.radius))
                    color: theme.colors.selection
                    Layout.alignment: Qt.AlignVCenter

                    SafeLabel {
                        id: noteCountLbl
                        anchors.centerIn: parent
                        text: String(backend.notes.length)
                        font.pixelSize: 11
                        color: theme.foreground
                    }
                }

                Item { Layout.fillWidth: true }

                AccentButton {
                    objectName: "notesNewButton"
                    text: qsTr("New note")
                    enabled: backend.connected
                    topInset: 0
                    bottomInset: 0
                    leftInset: 0
                    rightInset: 0
                    implicitHeight: 32
                    Layout.alignment: Qt.AlignVCenter
                    onClicked: {
                        dlg.flushNoteSave()
                        backend.createNote("", "")
                    }
                }

                Button {
                    id: closeBtn
                    objectName: "notesCloseButton"
                    implicitWidth: 32
                    implicitHeight: 32
                    padding: 0
                    leftPadding: 0
                    rightPadding: 0
                    topPadding: 0
                    bottomPadding: 0
                    topInset: 0
                    bottomInset: 0
                    leftInset: 0
                    rightInset: 0
                    focusPolicy: Qt.NoFocus
                    Layout.alignment: Qt.AlignVCenter
                    Material.roundedScale: theme.radius
                    ToolTip.visible: hovered
                    ToolTip.text: qsTr("Close")
                    onClicked: dlg.close()

                    background: Rectangle {
                        radius: Math.min(6, theme.radius)
                        color: closeBtn.down
                            ? theme.colors.selection
                            : (closeBtn.hovered
                                ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.08))
                                : "transparent")
                    }

                    contentItem: Item {
                        objectName: "notesCloseIcon"
                        Rectangle {
                            anchors.centerIn: parent
                            width: 12
                            height: 1.5
                            radius: 0.75
                            rotation: 45
                            color: theme.foreground
                        }
                        Rectangle {
                            anchors.centerIn: parent
                            width: 12
                            height: 1.5
                            radius: 0.75
                            rotation: -45
                            color: theme.foreground
                        }
                    }
                }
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
                                // This row can be gone after the save: that may show a new board.
                                const id = nRow.modelData.id
                                dlg.flushNoteSave()
                                dlg.selectedNoteId = id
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
                        objectName: "noteTitle"
                        Layout.fillWidth: true
                        placeholderText: qsTr("Title")
                        font.pixelSize: 18
                        font.bold: true
                        maximumLength: 200
                        // Not disabled: text that is not saved can still be selected and copied.
                        readOnly: !backend.connected
                        onTextChanged: dlg.edited("title")
                    }

                    ScrollView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        TextArea {
                            id: noteBodyArea
                            objectName: "noteBody"
                            wrapMode: TextArea.Wrap
                            textFormat: TextEdit.PlainText
                            placeholderText: qsTr("Write a note")
                            readOnly: !backend.connected
                            onTextChanged: dlg.edited("body")
                        }
                    }

                    RowLayout {
                        visible: dlg.saveError !== ""
                        Layout.fillWidth: true
                        spacing: 8

                        SafeLabel {
                            objectName: "noteSaveError"
                            Layout.fillWidth: true
                            text: qsTr("Not saved: %1").arg(dlg.saveError)
                            color: theme.colors.red
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Button {
                            text: qsTr("Retry")
                            flat: true
                            enabled: backend.connected
                            focusPolicy: Qt.NoFocus
                            Material.roundedScale: theme.radius
                            onClicked: dlg.flushNoteSave()
                        }
                    }

                    Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: theme.colors.selection }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        SafeButton {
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
                                // It stays open until it is gone. A refused deletion loses nothing.
                                autosaveTimer.stop()
                                dlg.confirmingDelete = false
                                backend.deleteNote(dlg.loadedNoteId)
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
