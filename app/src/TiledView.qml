import QtQuick
import QtQuick.Layouts

Item {
    id: tiledRoot

    required property var hostWindow
    property string addingColumnId: ""
    property string maximizedColumnId: ""

    signal requestAdd(string columnId)
    signal requestCancelAdd()
    signal requestEditColumn(var column)
    signal requestCreateColumn()
    signal requestMaximize(string columnId)

    readonly property int colCount: backend.columns.length
    readonly property int gridCols: {
        if (maximizedColumnId !== "") return 1
        if (colCount <= 1) return 1
        if (width < 760) return Math.min(2, colCount)
        if (colCount <= 3) return colCount
        if (colCount === 4) return 2
        return 3
    }
    readonly property int gridRows: maximizedColumnId !== "" ? 1 : Math.max(1, Math.ceil(colCount / gridCols))

    GridLayout {
        anchors.fill: parent
        anchors.margins: 12
        columns: tiledRoot.gridCols
        rowSpacing: 12
        columnSpacing: 12

        Repeater {
            model: backend.columns
            delegate: BoardColumn {
                required property var modelData
                required property int index
                visible: tiledRoot.maximizedColumnId === "" || tiledRoot.maximizedColumnId === modelData.id
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 160
                column: modelData
                columnIndex: index
                showMaximize: true
                isMaximized: tiledRoot.maximizedColumnId === modelData.id
                tasks: {
                    const _rev = backend.revision
                    return backend.tasksForColumn(
                        modelData.id,
                        hostWindow.searchQuery,
                        hostWindow.filterProjectId,
                        hostWindow.filterAssignee,
                        hostWindow.filterPriorities,
                        hostWindow.filterLabels
                    )
                }
                hostWindow: tiledRoot.hostWindow
                addingHere: tiledRoot.addingColumnId === modelData.id
                onRequestAdd: function(cid) { tiledRoot.requestAdd(cid) }
                onRequestCancelAdd: tiledRoot.requestCancelAdd()
                onRequestEditColumn: function(col) { tiledRoot.requestEditColumn(col) }
                onRequestCreateColumn: tiledRoot.requestCreateColumn()
                onRequestToggleMaximize: function(cid) {
                    tiledRoot.requestMaximize(tiledRoot.maximizedColumnId === cid ? "" : cid)
                }
            }
        }
    }
}
