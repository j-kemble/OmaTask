import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

// Asked when the window closes while typed text is not on the board.
Dialog {
    id: dlg
    anchors.centerIn: Overlay.overlay
    modal: true
    title: qsTr("Unsaved text")
    width: Math.min(440, Overlay.overlay ? Overlay.overlay.width - 48 : 440)
    Material.roundedScale: theme.radius

    Overlay.modal: Rectangle { color: Qt.rgba(0, 0, 0, 0.5) }

    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    signal quitAnyway()

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 400
        spacing: 12
        LayoutMirroring.enabled: dlg.rightToLeft
        LayoutMirroring.childrenInherit: true

        SafeLabel {
            Layout.fillWidth: true
            text: qsTr("Some of what you typed is not saved. It is lost if you quit now.")
            wrapMode: Text.Wrap
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Item { Layout.fillWidth: true }
            Button {
                text: qsTr("Quit anyway")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: dlg.quitAnyway()
            }
            AccentButton {
                text: qsTr("Keep open")
                onClicked: dlg.close()
            }
        }
    }
}
