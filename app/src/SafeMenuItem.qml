import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material

// Menu item for text from the board. The stock label guesses the format, so text that looks like
// HTML would be shown as such, and it takes "&" for a shortcut.
MenuItem {
    id: control

    contentItem: SafeLabel {
        readonly property real indicatorSpace: control.checkable && control.indicator
            ? control.indicator.width + control.spacing : 0
        // `mirrored` says which side things go to, so the label must not turn them around once more.
        LayoutMirroring.enabled: false
        leftPadding: control.mirrored ? 0 : indicatorSpace
        rightPadding: control.mirrored ? indicatorSpace : 0
        text: control.text
        font: control.font
        color: control.enabled ? control.Material.foreground : control.Material.hintTextColor
        horizontalAlignment: control.mirrored ? Text.AlignRight : Text.AlignLeft
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
}
