import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material

// Combo box for names from the board, for the reasons in SafeMenuItem. Its closed state is a text
// field, which shows plain text anyway.
ComboBox {
    id: control

    // The value that was chosen. Each new board makes a new model, and that alone would put the
    // choice back to the first row.
    property var picked: undefined

    function pick(value) {
        picked = value
        currentIndex = Math.max(0, indexOfValue(value))
    }

    onActivated: picked = currentValue
    onModelChanged: if (picked !== undefined) currentIndex = Math.max(0, indexOfValue(picked))

    delegate: SafeMenuItem {
        required property int index
        width: ListView.view ? ListView.view.width : implicitWidth
        text: control.textAt(index)
        highlighted: control.highlightedIndex === index
        Material.foreground: control.currentIndex === index ? control.Material.accent : control.Material.foreground
    }
}
