import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material

// Button for text from the board, for the reasons in SafeMenuItem.
Button {
    id: control

    contentItem: SafeLabel {
        text: control.text
        font: control.font
        color: control.enabled ? control.Material.foreground : control.Material.hintTextColor
        horizontalAlignment: Text.AlignHCenter
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
}
