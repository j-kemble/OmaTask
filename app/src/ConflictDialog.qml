import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

// Shows `backend.conflict`. Main.qml opens and closes it with that, so the next conflict, if there
// is one, takes the place of the one that was settled.
Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    // Only an answer settles it.
    closePolicy: Popup.NoAutoClose
    title: qsTr("Edit conflict")
    width: Math.min(500, Overlay.overlay ? Overlay.overlay.width - 48 : 500)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft

    readonly property var info: backend.conflict
    // The task or note is gone, so there is nothing left to save the text to.
    readonly property bool missing: Boolean(info && info.missing)

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 460
        spacing: 10
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        SafeLabel {
            Layout.fillWidth: true
            text: dlg.info && dlg.info.message ? dlg.info.message : qsTr("This item changed while you were editing it.")
            wrapMode: Text.Wrap
            color: theme.colors.yellow
        }

        SafeLabel { text: qsTr("Your version"); font.pixelSize: 12; color: theme.colors.muted; font.bold: true }
        Rectangle {
            Layout.fillWidth: true
            implicitHeight: Math.min(120, localTxt.implicitHeight + 16)
            radius: Math.min(6, theme.radius)
            color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.04))
            border.color: theme.colors.selection
            border.width: 1
            SafeLabel {
                id: localTxt
                anchors.fill: parent
                anchors.margins: 8
                text: dlg.info && dlg.info.localValue ? dlg.info.localValue : ""
                wrapMode: Text.Wrap
                elide: Text.ElideRight
            }
        }

        SafeLabel {
            visible: !dlg.missing
            text: qsTr("Current saved version")
            font.pixelSize: 12
            color: theme.colors.muted
            font.bold: true
        }
        Rectangle {
            visible: !dlg.missing
            Layout.fillWidth: true
            implicitHeight: Math.min(120, remoteTxt.implicitHeight + 16)
            radius: Math.min(6, theme.radius)
            color: Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.04))
            border.color: theme.colors.selection
            border.width: 1
            SafeLabel {
                id: remoteTxt
                anchors.fill: parent
                anchors.margins: 8
                text: dlg.info && dlg.info.remoteValue ? dlg.info.remoteValue : ""
                wrapMode: Text.Wrap
                elide: Text.ElideRight
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Item { Layout.fillWidth: true }
            Button {
                objectName: "conflictKeepTheirs"
                text: dlg.missing ? qsTr("Discard") : qsTr("Keep theirs")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: backend.clearConflict()
            }
            AccentButton {
                visible: !dlg.missing
                objectName: "conflictKeepMine"
                text: qsTr("Keep mine")
                onClicked: backend.resolveConflictKeepMine()
            }
            AccentButton {
                visible: dlg.missing
                text: qsTr("Copy your version")
                onClicked: backend.copyToClipboard(dlg.info.localValue)
            }
        }
    }
}
