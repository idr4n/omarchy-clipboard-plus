import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import QtQuick
import QtQuick.Effects
import QtQuick.Controls as Controls
import QtQuick.Dialogs as NativeDialogs
import qs.Commons
import qs.Ui
import "ClipboardHistory.js" as ClipboardHistory
import "Icons.js" as Icons

Item {
  id: root

  property string omarchyPath: Quickshell.env("OMARCHY_PATH")
  property bool opened: false
  property int openGeneration: 0
  property int publishedImageGeneration: -1
  property string filterText: ""
  property string typeFilter: "all"
  property int selectedIndex: 0
  property bool cursorActive: false
  property bool clearConfirmOpen: false
  property bool previewExpanded: false
  property bool editorOpen: false
  property string editorError: ""
  property string editorAcceptedText: ""
  property string editorDisplayText: ""
  property bool editorTextGuardActive: false
  property bool doubleHistoryWriteNewline: false
  property bool pendingEditedCopyOnly: false
  property bool pendingEditedAction: false
  property bool pendingEditedSave: false
  property bool historyWritePending: false
  property bool historyWriteReportedSaved: false
  property bool historyWriteFailed: false
  property var historyWriteExpected: null
  property var history: []
  readonly property var preparedHistory: ClipboardHistory.prepareRows(root.history)
  property string historyStatus: "loading"
  property bool historyContainsOversized: false
  property string historyError: ""
  property bool historyReadInFlight: false
  property bool historyReadPending: false
  property bool historyReadTimedOut: false

  // Pins and lists share Clipboard Plus's saved-item file; ClipboardFiles.sh owns its location.
  readonly property string pinsImageDirectory: Quickshell.env("HOME") + "/.local/share/io.github.idr4n.clipboard-plus/images"
  readonly property string oldPinsImageDirectory: Quickshell.env("HOME") + "/.local/state/omarchy/clipboard-plus-pins"
  property string pinsFingerprint: ""
  property var pinsFileReadCallback: null
  readonly property string savedItemsChanged: "Saved items changed on another machine and were reloaded; try again"
  property var store: ClipboardHistory.emptyStore()
  readonly property var pins: ClipboardHistory.storePins(root.store)
  readonly property bool hasLists: root.store.lists.length > 0
  // The store holds the last confirmed data. Tabs and the overview also show queued moves.
  property var pendingListOrder: null
  property bool listOrderWriting: false
  property int pinsReadPickerGeneration: -1
  readonly property var tabLists: root.pendingListOrder
    ? root.pendingListOrder.map(function(id) { return ClipboardHistory.findList(root.store, id) })
    : root.store.lists
  onTabListsChanged: Qt.callLater(root.ensureActiveTabVisible)
  property string activeListId: ""
  readonly property var activeList: ClipboardHistory.findList(root.store, root.activeListId)
  readonly property var preparedList: root.activeList
    ? ClipboardHistory.prepareListRows(root.store, root.activeListId)
    : []
  readonly property string searchPlaceholder: root.activeList
    ? "Search " + root.activeList.name + "…"
    : "Search clipboard…"
  readonly property var activeListEmpty: root.activeList
    ? ClipboardHistory.listEmptyText(root.activeList.name, root.filterText, root.typeFilter, root.activeList.items.length)
    : null
  readonly property string emptyTitle: root.activeListEmpty ? root.activeListEmpty.title : root.emptyHistoryText()
  readonly property string emptyDetail: root.activeListEmpty ? root.activeListEmpty.detail : ""
  property string pinsStatus: "loading"
  property string pinsError: ""
  property bool pinsBusy: false
  property bool pinsReadPending: false
  property bool pinsReadInFlight: false
  onPinsBusyChanged: if (!pinsBusy && pinsReadPending) Qt.callLater(root.resumePinsRead)
  property bool pinsReadTimedOut: false
  property bool pinsReadCompleting: false
  // A full read refreshes migration, conflict and recovery diagnostics.
  property bool pinsReadFull: false
  property string storeReadError: ""
  // A deferred open has its own conflict allowance and pruning pass. A read
  // already in flight finishes against the opening that requested it.
  property var openingSync: ({ conflicts: [], merged: [], pruned: false })
  property var pinsReadSync: null
  property var missingImageUrls: ({})
  readonly property string imageSyncError: "This image has not synced to this machine yet"
  property string pendingStoreReadError: ""
  property var pendingPinsReadCallbacks: []
  property var pinsReadCallbacks: []
  property var pendingImageReleases: []
  // The pin-action message currently shown in historyError, so it can be cleared
  // without touching unrelated history errors. A "pins unavailable" message clears
  // once pins are read successfully; other pin errors (a failed save) stay until the
  // next successful pins write or the overlay reopens.
  property string pinActionError: ""
  property bool pinActionErrorIsState: false
  // Whether the pin error has been on screen; one reported while the overlay was
  // closed survives the next open and clears on the open after that.
  property bool pinActionErrorShown: false
  // Pins file and image updates are killed and reported if they hang.
  readonly property int pinsJobTimeout: 10000
  readonly property int pinImageTimeout: 30000
  readonly property var preparedPins: ClipboardHistory.preparePins(root.pins)
  readonly property bool clipboardSearchActive: root.activeListId === "" && root.filterText.trim() !== ""
  readonly property var preparedListed: root.clipboardSearchActive ? ClipboardHistory.prepareListedRows(root.store) : []
  readonly property var pinnedKeys: ClipboardHistory.pinnedKeySet(root.pins)
  property int pinnedMatchCount: 0
  property int listsMatchCount: 0
  property int listsShownCount: 0
  property int recentMatchCount: 0
  property string renameItemId: ""
  property string renameInitial: ""
  property string renameDefault: ""
  property string renameText: ""
  property bool renameSelectAll: false
  property var renameField: null
  property bool displayRebuildDeferred: false
  property var deferredSelectionSource: null
  readonly property bool renaming: root.renameItemId !== ""
  property string confirmKind: "clear"
  property string confirmItemId: ""
  property string confirmListId: ""
  property string confirmListName: ""
  property string footerNotice: ""
  property bool pendingMergeNotice: false
  // The panel hides during an external action, and the editor replaces the footer.
  readonly property bool canShowMergeNotice: pendingMergeNotice && opened && !externalBusy && !editorOpen
    && !historyError && !pinsError
  onCanShowMergeNoticeChanged: if (root.canShowMergeNotice) Qt.callLater(root.showPendingMergeNotice)

  property bool actionsOpen: false
  property bool actionsFromEditor: false
  property bool actionsHasEntry: false
  property string actionsActiveListId: ""
  property string actionsQuery: ""
  property int actionsSelectedIndex: 0
  property var actionsCatalog: []
  property var actionsHistory: null
  property var actionsEntry: null
  property int actionsHistoryIndex: -1
  property bool actionsStored: false
  property var actionsStore: null
  property string actionsItemId: ""
  readonly property var matchingActions: ClipboardHistory.filterActions(root.actionsCatalog, root.actionsQuery)

  property bool listPickerOpen: false
  property string listPickerMode: "save"
  property string listPickerQuery: ""
  property int listPickerSelectedIndex: 0
  property int listPickerGeneration: 0
  property bool listPickerStored: false
  property string listPickerItemId: ""
  property string listPickerSubtitle: ""
  property var listPickerHistory: null
  property int listPickerHistoryIndex: -1
  property var listPickerEntry: null
  property string listPickerImageSuffix: ""
  // Present only while Rename or Delete belongs to the overview.
  property var listPickerReturn: null
  // A rename can stop matching the old query. Keep the target visible until the next edit.
  property string listPickerRevealedId: ""
  property string listPickerListId: ""
  readonly property var listPickerRenameTarget: root.listPickerOpen && root.listPickerMode === "rename"
    ? ClipboardHistory.findList(root.store, root.listPickerListId)
    : null
  readonly property string listPickerEffectiveItemId: !root.listPickerOpen || root.listPickerMode !== "save"
    ? ""
    : (root.listPickerStored
      ? root.listPickerItemId
      : ClipboardHistory.findSavedItem(root.store, root.listPickerEntry))
  readonly property var listPickerDisplayRows: root.buildListPickerRows()

  readonly property var textActions: [
    { id: "trim-lines", label: "Trim each line", aliases: ["strip whitespace"], transform: true },
    { id: "trim-trailing", label: "Trim trailing whitespace", aliases: ["rstrip end spaces"], transform: true },
    { id: "remove-leading-tabs", label: "Remove leading tabs", aliases: ["untab indent"], transform: true },
    { id: "dedent", label: "Dedent", aliases: ["remove common indentation"], transform: true },
    { id: "join-lines", label: "Join lines", aliases: ["single line flatten"], transform: true },
    { id: "remove-empty-lines", label: "Remove empty lines", aliases: ["remove blank lines"], transform: true },
    { id: "deduplicate-lines", label: "Remove duplicate lines", aliases: ["dedup unique"], transform: true },
    { id: "sort-ascending", label: "Sort lines ascending", aliases: ["sort asc alphabetize a-z"], transform: true },
    { id: "sort-descending", label: "Sort lines descending", aliases: ["sort desc z-a"], transform: true },
    { id: "uppercase", label: "Uppercase", aliases: ["upper caps"], transform: true },
    { id: "lowercase", label: "Lowercase", aliases: ["lower"], transform: true }
  ]

  // Link favicons (docs/clipboard-layout-pins/spec.md, slice 3). The session map
  // (host -> { status, file, tone, expires }) keeps scrolling and filtering from respawning
  // the helper; ClipboardFavicon.py keeps the persistent cache. One helper runs at a
  // time, fed only by link rows inside the visible list area, and it never takes the
  // overlay's external-action state.
  readonly property string faviconDirectory: ClipboardHistory.faviconDirectory(
    Quickshell.env("XDG_CACHE_HOME"), Quickshell.env("HOME"))
  readonly property int faviconQueueLimit: 20
  readonly property int faviconTimeout: 5000
  readonly property int faviconMapLimit: 1000
  readonly property var faviconLifetimes: ({ ok: 86400000, none: 3600000, retry: 600000 })
  property var faviconStates: ({})
  property int faviconRevision: 0
  property var faviconQueue: []
  property var faviconJob: null
  property string faviconJobHost: ""
  property int faviconGeneration: 0

  property int externalGeneration: 0
  property bool externalBusy: false
  property var externalContext: null
  property var externalJob: null

  onHistoryChanged: root.invalidateHistoryActions()
  onHistoryReadPendingChanged: if (root.historyReadPending) root.invalidateHistoryActions()
  onHistoryReadInFlightChanged: if (root.historyReadInFlight) root.invalidateHistoryActions()
  onHistoryWritePendingChanged: if (root.historyWritePending) root.invalidateHistoryActions()
  onOpenedChanged: if (!root.opened) {
    root.listPickerReturn = null
    root.stopFavicons()
    root.cancelRename(false)
    root.closeActions(false)
    root.closeListPicker(false)
    root.cancelExternalAction()
  }
  onEditorOpenChanged: if (!root.editorOpen && root.actionsFromEditor) root.closeActions()
  onClearConfirmOpenChanged: if (root.clearConfirmOpen) {
    root.closeActions(false)
    root.closeListPicker(false)
    keyCatcher.forceActiveFocus()
  }
  onMatchingActionsChanged: {
    root.actionsSelectedIndex = 0
    Qt.callLater(function() {
      if (root.actionsOpen) root.selectAction(0)
    })
  }
  onListPickerQueryChanged: {
    root.listPickerRevealedId = ""
    if (listPickerSearch.text !== root.listPickerQuery) listPickerSearch.text = root.listPickerQuery
    root.listPickerSelectedIndex = 0
    Qt.callLater(function() {
      if (root.listPickerOpen) root.positionListPickerAtSelected()
    })
  }
  onListPickerDisplayRowsChanged: {
    var count = root.listPickerDisplayRows.length
    if (count === 0) root.listPickerSelectedIndex = 0
    else if (root.listPickerSelectedIndex >= count) root.listPickerSelectedIndex = count - 1
  }

  property var expandedSource: null
  onPreviewExpandedChanged: if (!root.previewExpanded) root.expandedSource = null
  property string expandedKind: ""
  property string expandedText: ""
  property string expandedImage: ""
  property var expandedColor: null
  property bool expandedTruncated: false
  property int expandedTotalLength: 0

  property string historyPath: Quickshell.env("HOME") + "/.local/state/omarchy/clipboard-history.json"
  property color background: Color.menu.background
  property color foreground: Color.menu.text
  property color border: Color.menu.border
  property var borderSpec: Border.surfaceSpec("menu", "border", border, Math.max(1, Style.space(2)))
  property color scrim: Color.menu.scrim
  property color selectedBackground: Color.menu.selectedBackground
  property color selectedText: Color.menu.selectedText
  // The theme colors a favicon plate is chosen against (ClipboardHistory.faviconPlate);
  // rebuilt when the theme changes, so plates follow it live.
  readonly property var faviconColors: ({
    background: root.background,
    fallbackBackground: Color.background,
    foreground: root.foreground,
    selectedBackground: root.selectedBackground,
    selectedText: root.selectedText
  })
  readonly property int cornerRadius: Style.cornerRadius
  // Surfaces nested one level inside the card follow its corners; see the corner rule in docs/clipboard-layout-pins/spec.md.
  readonly property real innerRadius: root.cornerRadius > 0
    ? Math.max(root.cornerRadius - root.contentMargin, Math.round(root.cornerRadius * 0.6))
    : 0
  property string fontFamily: Style.font.menuFamily
  property int contentMargin: Style.spacing.panelPadding
  property int contentSpacing: Style.spacing.md
  property int headerHeight: Math.max(Style.space(38), Style.font.title + Style.spacing.controlPaddingY * 2)
  property int footerHeight: Math.max(Style.space(28), Style.font.caption + Style.spacing.controlPaddingY)
  // The card's largest size. Image previews decode at it, not at the card's current
  // size: a hidden panel reports 0×0, so the current size changes on every open,
  // and each change decoded the image again, blank meanwhile.
  readonly property int cardMaxWidth: Style.space(940)
  readonly property int cardMaxHeight: Style.space(640)
  property int cardWidth: Math.min(root.cardMaxWidth, panel.width - Style.gapsOut * 2)
  property real cardHeight: root.fullRowCapacity > 0
    ? Math.min(root.cardHeightLimit, root.listChromeHeight
      + root.fullRowCapacity * (root.rowHeight + resultList.spacing) - resultList.spacing)
    : root.cardHeightLimit
  property int rowHeight: Math.max(Style.space(64), Style.font.title + Style.font.caption + Style.space(24))
  // Fit the viewport to whole rows without tying its height to results or scroll position.
  readonly property real cardHeightLimit: Math.max(0, Math.min(root.cardMaxHeight, panel.height - Style.gapsOut * 2))
  property int searchFieldHeight: Math.max(root.headerHeight + Style.space(6), filterBar.height + Style.space(16))
  // Breathing room between the search field and the list/preview, as in the reference layout.
  property int searchGap: Math.max(root.contentSpacing * 2, Style.space(22))
  property int countHeaderHeight: Math.max(Style.space(16), Style.font.caption + Style.space(6))
  property int sectionHeaderHeight: Math.max(Style.space(22), Style.font.caption + Style.space(10))
  readonly property real captionLetterSpacing: Style.spaceReal(1.5)
  readonly property real listChromeHeight: card.contentTopInset + card.contentBottomInset
    + root.searchFieldHeight + root.searchGap + root.countHeaderHeight + root.footerHeight + root.contentSpacing * 2
  readonly property int fullRowCapacity: Math.max(0, Math.floor(
    (root.cardHeightLimit - root.listChromeHeight + resultList.spacing) / (root.rowHeight + resultList.spacing)))
  readonly property int historyLimit: ClipboardHistory.maxHistoryEntries
  property int displayLimit: 60
  property int matchCount: 0

  readonly property var typeFilters: ["all", "text", "links", "images", "colors"]
  readonly property var filterIcons: ({ all: "", text: "text", links: "link", images: "image", colors: "color" })

  onTypeFilterChanged: Qt.callLater(root.ensureActiveFilterVisible)
  onActiveListIdChanged: Qt.callLater(root.ensureActiveTabVisible)

  component ImageStatusLabel: Text {
    required property string fileStatus
    text: fileStatus === "missing" ? "Not on this machine yet" : "Image could not be loaded"
    textFormat: Text.PlainText
    color: root.foreground
    font.family: root.fontFamily
    font.pixelSize: Style.font.title
  }

  // Hugeicons stroke-rounded icon from Icons.js, rendered as an SVG image on its 24-unit
  // grid at the item's device-pixel size. An Image, unlike a Shape, is clipped by every
  // clipping ancestor on all scene-graph backends, so partially visible rows stay inside
  // the list.
  component HugeIcon: Image {
    id: icon
    property string name: ""
    property color color: root.foreground
    property bool filled: false

    // Image derives its implicit size from the source, so the default size is explicit.
    width: Style.font.heading
    height: width
    sourceSize.width: Math.max(1, Math.ceil(width * Screen.devicePixelRatio))
    sourceSize.height: Math.max(1, Math.ceil(height * Screen.devicePixelRatio))
    fillMode: Image.PreserveAspectFit
    smooth: true
    source: root.iconSource(icon.name, icon.color, icon.filled)
  }

  // Inline SVG built only from the bundled, trusted Icons.js path data.
  function iconSource(name, color, filled) {
    var paths = Object.prototype.hasOwnProperty.call(Icons.paths, name) ? Icons.paths[name] : []
    if (paths.length === 0) return ""
    var paint = "rgb(" + Math.round(color.r * 255) + "," + Math.round(color.g * 255) + "," + Math.round(color.b * 255) + ")"
    var alpha = Math.round(color.a * 1000) / 1000
    var body = ""
    for (var i = 0; i < paths.length; i++) body += '<path d="' + paths[i] + '"/>'
    // A translucent color applies to the icon as a whole (group opacity), so a filled
    // icon's overlapping fill and stroke are not composited twice.
    if (alpha < 1) body = '<g opacity="' + alpha + '">' + body + "</g>"
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + Icons.viewBox + " " + Icons.viewBox + '"'
      + ' fill="' + (filled ? paint : "none") + '"'
      + ' stroke="' + paint + '" stroke-width="' + Icons.strokeWidth + '"'
      + ' stroke-linecap="round" stroke-linejoin="round">' + body + "</svg>"
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg)
  }

  component FilterPill: Rectangle {
    id: pill
    property string filter: ""
    readonly property bool current: root.typeFilter === pill.filter
    readonly property color contentColor: current ? root.selectedText : root.foreground
    readonly property real horizontalPadding: Style.space(10)

    implicitWidth: pillContent.implicitWidth + horizontalPadding * 2
    implicitHeight: Math.max(Style.space(24), pillLabel.implicitHeight + Style.space(4))
    radius: Math.min(height / 2, root.innerRadius)
    color: current ? root.selectedBackground
      : pillMouse.containsMouse ? Style.hoverFillFor(root.foreground, root.selectedText)
      : "transparent"

    Row {
      id: pillContent
      anchors.centerIn: parent
      spacing: Style.spacing.controlGap

      HugeIcon {
        anchors.verticalCenter: parent.verticalCenter
        visible: name !== ""
        name: root.filterIcons[pill.filter] || ""
        width: Style.font.caption + Style.space(2)
        height: width
        color: pill.contentColor
      }

      Text {
        id: pillLabel
        anchors.verticalCenter: parent.verticalCenter
        text: pill.filter.charAt(0).toUpperCase() + pill.filter.slice(1)
        textFormat: Text.PlainText
        color: pill.contentColor
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: pill.current
      }
    }

    MouseArea {
      id: pillMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: root.setTypeFilter(pill.filter)
    }
  }

  component TabButton: Rectangle {
    id: tabButton
    required property string iconName
    signal clicked()
    implicitWidth: Math.max(root.countHeaderHeight, buttonIcon.width + Style.space(12))
    implicitHeight: root.countHeaderHeight
    height: parent.height
    radius: Math.min(height / 2, root.innerRadius)
    color: buttonMouse.containsMouse
      ? Style.hoverFillFor(root.foreground, root.selectedText)
      : "transparent"

    HugeIcon {
      id: buttonIcon
      anchors.centerIn: parent
      width: Style.font.caption + Style.space(2)
      height: width
      name: tabButton.iconName
      color: root.foreground
      opacity: buttonMouse.containsMouse ? 0.9 : 0.55
    }

    MouseArea {
      id: buttonMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: tabButton.clicked()
    }
  }

  component TabChip: Rectangle {
    id: tab
    property string listId: ""
    property string label: ""
    property string countLabel: ""
    readonly property bool current: root.activeListId === tab.listId
    readonly property color contentColor: current ? root.selectedText : root.foreground
    readonly property real horizontalPadding: Style.space(8)
    readonly property real maxLabelWidth: Style.space(140)
    readonly property real labelWidth: Math.min(tabName.implicitWidth, maxLabelWidth)
    readonly property bool showCount: current && countLabel !== ""

    implicitWidth: labelWidth + (showCount ? tabCount.implicitWidth : 0) + horizontalPadding * 2
    implicitHeight: root.countHeaderHeight
    radius: Math.min(height / 2, root.innerRadius)
    color: current ? root.selectedBackground
      : tabMouse.containsMouse ? Style.hoverFillFor(root.foreground, root.selectedText)
      : "transparent"

    Row {
      anchors.centerIn: parent
      height: parent.height
      spacing: 0

      Text {
        id: tabName
        width: tab.labelWidth
        height: parent.height
        text: tab.label
        textFormat: Text.PlainText
        color: tab.contentColor
        opacity: tab.current ? 1 : 0.5
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: tab.current
        font.letterSpacing: root.captionLetterSpacing
        elide: Text.ElideRight
        verticalAlignment: Text.AlignVCenter
      }

      Text {
        id: tabCount
        visible: tab.showCount
        height: parent.height
        text: tab.showCount ? " · " + tab.countLabel : ""
        textFormat: Text.PlainText
        color: tab.contentColor
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: true
        font.letterSpacing: root.captionLetterSpacing
        verticalAlignment: Text.AlignVCenter
      }
    }

    MouseArea {
      id: tabMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: root.selectTab(tab.listId)
    }
  }

  component ColorSwatch: Item {
    id: swatch
    property color value: "transparent"
    property real cornerRadius: root.innerRadius
    property real borderWidth: Style.normalBorderWidth
    readonly property color checkerLight: Qt.rgba(root.background.r, root.background.g, root.background.b, 1)
    readonly property color checkerDark: Qt.tint(checkerLight, Util.alpha(root.foreground, 0.25))

    Canvas {
      id: checker
      anchors.fill: parent
      visible: swatch.value.a < 1
      onVisibleChanged: if (visible) requestPaint()
      onWidthChanged: requestPaint()
      onHeightChanged: requestPaint()
      Connections {
        target: swatch
        function onCheckerLightChanged() { checker.requestPaint() }
        function onCheckerDarkChanged() { checker.requestPaint() }
        function onCornerRadiusChanged() { checker.requestPaint() }
      }
      onPaint: {
        var context = getContext("2d")
        context.clearRect(0, 0, width, height)
        var radius = Math.min(swatch.cornerRadius, width / 2, height / 2)
        context.save()
        context.beginPath()
        context.moveTo(radius, 0)
        context.arcTo(width, 0, width, height, radius)
        context.arcTo(width, height, 0, height, radius)
        context.arcTo(0, height, 0, 0, radius)
        context.arcTo(0, 0, width, 0, radius)
        context.closePath()
        context.clip()
        context.fillStyle = swatch.checkerLight
        context.fillRect(0, 0, width, height)
        context.fillStyle = swatch.checkerDark
        var cell = Math.max(2, Math.min(Style.space(10), Math.floor(Math.min(width, height) / 4)))
        for (var y = 0; y < height; y += cell) {
          for (var x = 0; x < width; x += cell) {
            if ((Math.floor(x / cell) + Math.floor(y / cell)) % 2)
              context.fillRect(x, y, cell, cell)
          }
        }
        context.restore()
      }
    }

    Rectangle {
      anchors.fill: parent
      radius: swatch.cornerRadius
      color: swatch.value
      border.width: swatch.borderWidth
      border.color: root.border
    }
  }

  component SavedItemTitle: Item {
    id: heading
    required property string itemName
    visible: itemName.length > 0
    height: visible ? titleText.implicitHeight + Style.space(12) + divider.height : 0

    Rectangle {
      anchors.fill: titleMouse
      radius: root.innerRadius
      color: titleMouse.containsMouse ? Style.hoverFillFor(root.foreground, root.selectedText) : "transparent"
    }

    Text {
      id: titleText
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: titleMouse.verticalCenter
      text: heading.itemName
      textFormat: Text.PlainText
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.title
      font.bold: true
      elide: Text.ElideRight
    }

    MouseArea {
      id: titleMouse
      anchors.fill: parent
      anchors.bottomMargin: divider.height
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: {
        if (root.renaming) root.restoreFocus()
        else root.startRename()
      }
    }

    Rectangle {
      id: divider
      anchors.bottom: parent.bottom
      width: parent.width
      height: Style.normalBorderWidth
      color: root.border
    }
  }

  component ColorPreview: Column {
    property var value: null
    property real swatchSize: Style.space(170)
    property real hexFontSize: Style.font.heading
    readonly property real labelHeight: hexLabel.implicitHeight + rgbLabel.implicitHeight + hslLabel.implicitHeight + spacing * 3
    spacing: Style.space(12)

    ColorSwatch {
      anchors.horizontalCenter: parent.horizontalCenter
      width: Math.max(1, parent.swatchSize)
      height: width
      value: parent.value ? parent.value.swatchColor : "transparent"
    }
    Text {
      id: hexLabel
      anchors.horizontalCenter: parent.horizontalCenter
      text: parent.value ? parent.value.colorHex : ""
      textFormat: Text.PlainText
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: parent.hexFontSize
      font.bold: true
    }
    Text {
      id: rgbLabel
      anchors.horizontalCenter: parent.horizontalCenter
      text: parent.value ? parent.value.colorRgb : ""
      textFormat: Text.PlainText
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      id: hslLabel
      anchors.horizontalCenter: parent.horizontalCenter
      text: parent.value ? parent.value.colorHsl : ""
      textFormat: Text.PlainText
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  TextMetrics {
    id: ordinalMetrics
    font.family: root.fontFamily
    font.pixelSize: Style.font.heading
    text: Math.max(root.listsShownCount, displayModel.count - root.pinnedMatchCount - root.listsShownCount) >= 100 ? "000" : "00"
  }

  function open(payloadJson) {
    root.openGeneration++
    root.openingSync = { conflicts: [], merged: [], pruned: false }
    // A pin error already seen is dropped; one that arrived while closed shows now.
    if (root.pinActionErrorShown) root.clearPinActionError()
    else if (root.pinActionError) root.pinActionErrorShown = true
    root.cancelExternalAction()
    root.cancelRename(false)
    root.closeActions(false)
    root.closeListPicker(false)
    root.clearFooterNotice()
    root.cancelEditedHistoryAction()
    root.opened = true
    root.activeListId = ""
    root.filterText = ""
    root.typeFilter = "all"
    root.selectedIndex = 0
    root.cursorActive = true
    root.previewExpanded = false
    root.editorOpen = false
    root.editorError = ""
    root.editorAcceptedText = ""
    textEditor.text = ""
    root.disarmPointer()
    root.rebuildDisplay()
    root.startPinsRead()
    Qt.callLater(root.ensureActiveTabVisible)
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function close() {
    root.cancelExternalAction()
    root.cancelRename(false)
    root.closeListPicker(false)
    root.cancelEditedHistoryAction()
    root.cancelClearHistory(false)
    root.previewExpanded = false
    root.editorOpen = false
    root.editorError = ""
    textEditor.text = ""
    root.opened = false
  }

  function toggle() {
    if (root.opened && !root.externalBusy) root.close()
    else root.open("{}")
  }

  // With a source, the selected entry is followed to its position in the new history
  // (positional fallback when it is gone); without one, the index is kept.
  function applyHistoryResult(result, source) {
    root.historyStatus = result.status
    root.historyContainsOversized = !!result.containsOversized
    root.history = result.entries
    if (result.status !== "ok") {
      root.cancelEditedHistoryAction()
      root.editorOpen = false
      root.editorError = ""
      root.editorAcceptedText = ""
      textEditor.text = ""
    } else if (!root.historyContainsOversized
               && (!root.pinActionError || root.historyError !== root.pinActionError)) {
      // A pending pin error outlives history reloads until the user has seen it.
      root.historyError = ""
    }
    if (!root.opened) return
    if (source) root.rebuildAfterHistoryWrite(source, root.historyIndexForSource(source))
    else root.rebuildDisplay()
  }

  // Where the entry behind a history-row source now sits in history, or -1.
  function historyIndexForSource(source) {
    if (!source || source.historyIndex === undefined || !source.keys || source.keys.length === 0) return -1
    var rows = root.preparedHistory
    for (var i = 0; i < rows.length; i++) {
      if (ClipboardHistory.keysIntersect(rows[i].matchKeys, source.keys)) return rows[i].index
    }
    return -1
  }

  function resetHistoryWrite() {
    root.historyWritePending = false
    root.historyWriteReportedSaved = false
    root.historyWriteFailed = false
    root.historyWriteExpected = null
  }

  function resolveHistoryResult(result) {
    if (!root.historyWritePending) {
      root.applyHistoryResult(result)
      return
    }
    // Quickshell 0.3.1 may report saved after an atomic commit failure.
    // Only a bounded reread matching the expected history confirms the write.
    var disposition = ClipboardHistory.historyWriteDisposition(
      result,
      root.historyWriteExpected,
      root.historyWriteReportedSaved,
      root.historyWriteFailed
    )
    if (disposition === "pending") return

    var writeSucceeded = disposition === "confirmed"
    var shouldReport = root.pendingEditedAction
    root.resetHistoryWrite()

    if (writeSucceeded) {
      root.applyHistoryResult(result)
      root.completeEditedHistoryAction()
      return
    }

    root.pendingEditedSave = false
    root.pendingEditedAction = false
    root.pendingEditedCopyOnly = false
    // The insertion moved the selected entry; follow it back into the history on disk.
    root.applyHistoryResult(result, root.selectedSource())
    if (shouldReport && root.editorOpen)
      root.editorError = "Could not confirm the edited clipboard text on disk"
    else
      root.historyError = "Could not confirm the clipboard history update on disk"
  }

  function loadHistory(raw) {
    root.resolveHistoryResult(ClipboardHistory.parseHistory(raw))
  }

  function refuseHistory(status) {
    root.resolveHistoryResult({ status: status, entries: [] })
  }

  function emptyHistoryText() {
    if (root.historyStatus === "loading") return "Loading clipboard history…"
    if (root.historyStatus === "oversized") return "Clipboard history is too large"
    if (root.historyStatus === "unreadable") return "Clipboard history is unavailable"
    if (root.historyStatus === "invalid") return "Clipboard history is invalid"
    if (root.history.length === 0 && root.pins.length === 0
        && !(root.clipboardSearchActive && ClipboardHistory.listedItemCount(root.store) > 0))
      return "Clipboard is empty"
    if (!root.filterText) return "No entries for this filter"
    return "No matches for “" + root.filterText + "”"
  }

  function scheduleHistoryReload() {
    root.historyReadPending = true
    historyReloadTimer.restart()
  }

  function startHistoryRead() {
    if (root.historyReadInFlight) return

    root.historyReadPending = false
    root.historyReadTimedOut = false
    root.historyReadInFlight = true
    historyReadProcess.command = [
      "head",
      "-c",
      String(ClipboardHistory.maxHistoryFileBytes + 1),
      "--",
      root.historyPath
    ]
    historyReadProcess.running = true
    historyReadWatchdog.restart()
  }

  function finishHistoryRead(exitCode) {
    if (!root.historyReadInFlight) return

    historyReadWatchdog.stop()
    root.historyReadInFlight = false
    if (root.historyReadPending) {
      historyReloadTimer.restart()
      return
    }

    if (root.historyReadTimedOut || exitCode !== 0) {
      root.refuseHistory("unreadable")
    } else if (historyReadOutput.data.byteLength > ClipboardHistory.maxHistoryFileBytes) {
      root.refuseHistory("oversized")
    } else {
      root.loadHistory(historyReadOutput.text)
    }
  }

  function saveHistory() {
    if (root.historyActionBlocked()) return false
    if (root.historyStatus !== "ok") {
      root.historyError = "Clipboard history is unavailable; reload before modifying it"
      return false
    }

    // With preload disabled, FileView compares against its own last write.
    // Alternate legal JSON whitespace so an external change can always be overwritten.
    var serialized = ClipboardHistory.serializeHistory(
      root.history,
      root.historyLimit,
      root.doubleHistoryWriteNewline ? 2 : 1
    )
    if (serialized.status !== "ok") {
      root.historyError = serialized.containsOversized
        ? "History with oversized entries can only be cleared or changed in the stock manager"
        : "Clipboard history exceeds its size limit"
      return false
    }

    root.doubleHistoryWriteNewline = !root.doubleHistoryWriteNewline
    root.historyError = ""
    root.historyContainsOversized = false
    historyFile.setText(serialized.text)
    root.historyWriteExpected = root.history
    root.historyWriteReportedSaved = false
    root.historyWriteFailed = false
    root.historyWritePending = true
    return true
  }

  function historyActionBlocked() {
    if (root.historyWritePending) {
      root.historyError = "Clipboard history update is still being confirmed"
      return true
    }
    if (root.historyReadPending || root.historyReadInFlight) {
      root.historyError = "Clipboard history reload is still in progress"
      return true
    }
    return false
  }

  function requestClearHistory() {
    if (root.activeListId) return
    if (root.historyActionBlocked()) return
    if (root.historyStatus !== "ok"
        && root.historyStatus !== "oversized"
        && root.historyStatus !== "invalid")
      return
    if (root.history.length === 0 && root.historyStatus === "ok") return
    root.confirmKind = "clear"
    root.confirmItemId = ""
    root.confirmListId = ""
    root.confirmListName = ""
    clearConfirm.selectedIndex = 0
    root.clearConfirmOpen = true
  }

  function cancelClearHistory(refocus) {
    root.clearConfirmOpen = false
    root.confirmItemId = ""
    root.confirmListId = ""
    root.confirmListName = ""
    root.disarmPointer()
    var cursor = root.listPickerReturn
    root.listPickerReturn = null
    if (refocus !== false && cursor) root.openAllLists(cursor)
    else if (refocus !== false) Qt.callLater(root.restoreFocus)
  }

  function confirmClearHistory() {
    if (root.historyActionBlocked()) return
    root.history = ClipboardHistory.clearHistory()
    root.historyStatus = "ok"
    root.historyContainsOversized = false
    root.saveHistory()
    root.selectedIndex = 0
    root.cursorActive = false
    root.disarmPointer()
    root.clearConfirmOpen = false
    root.rebuildDisplay()
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function confirmDialogAccepted() {
    if (root.confirmKind === "list-remove") {
      var listId = root.confirmListId
      var itemId = root.confirmItemId
      root.cancelClearHistory()
      root.removeListItem(listId, itemId)
      return
    }
    if (root.confirmKind === "list-delete") {
      var deleteListId = root.confirmListId
      var deleteListName = root.confirmListName
      if (root.pinsActionBlocked()) return
      root.cancelClearHistory()
      root.confirmDeleteList(deleteListId, deleteListName)
      return
    }
    if (root.confirmKind === "unpin") {
      var unpinId = root.confirmItemId
      root.cancelClearHistory()
      if (root.storedItem(unpinId)) root.unpinStoredItem(unpinId, true)
      return
    }
    root.confirmClearHistory()
  }

  function removeDisplayIndex(index) {
    if (index < 0 || index >= displayModel.count) return
    var row = displayModel.get(index)
    if (root.activeList) {
      root.requestRemoveFromList(row)
      return
    }
    if (row.section === "lists") {
      root.showFooterNotice("Saved in " + row.listLabel + "; Ctrl+L changes its lists")
      return
    }
    if (row.stored) {
      root.requestDeletePinned(row)
      return
    }
    if (root.historyActionBlocked()) return

    var previousHistory = root.history
    root.history = ClipboardHistory.removeEntryAt(root.history, row.historyIndex)
    if (!root.saveHistory()) {
      root.history = previousHistory
      return
    }

    if (displayModel.count <= 1) {
      root.selectedIndex = 0
      root.cursorActive = false
    } else if (root.selectedIndex >= displayModel.count - 1) {
      root.selectedIndex = displayModel.count - 2
    }

    root.disarmPointer()
    root.rebuildDisplay()
  }

  function rowSubtitle(row) {
    if (row.entryType === "oversized") return "Text · Too large to preview"
    if (row.entryType === "image") return "Image · " + row.mime
    if (row.entryType === "link") return "Link · " + row.linkDomain
    if (row.entryType === "file") {
      var label = row.previewImage ? "Image file" : (row.fileCount === 1 ? "File" : row.fileCount + " files")
      return label + (row.directory ? " · " + row.directory : "")
    }
    return (row.entryType === "color" ? "Color" : "Text")
      + " · " + row.wordCount + (row.wordCount === 1 ? " word" : " words")
      + " · " + row.lineCount + (row.lineCount === 1 ? " line" : " lines")
  }

  function clipboardSections() {
    return ClipboardHistory.displaySections(root.preparedPins, root.preparedHistory, root.filterText,
      root.displayLimit, root.typeFilter, root.pinnedKeys, root.preparedListed)
  }

  function sectionPosition(index, section) {
    if (section === "lists") return index - root.pinnedMatchCount + 1
    if (section === "recent") return index - root.pinnedMatchCount - root.listsShownCount + 1
    return index + 1
  }

  function sectionCount(section) {
    if (section === "pinned") return root.pinnedMatchCount
    if (section === "lists") return root.listsMatchCount
    return root.recentMatchCount
  }

  function selectedSource() {
    var row = root.selectedRow()
    if (!row) return null
    if (row.stored)
      return { itemId: row.itemId, keys: ClipboardHistory.pinMatchKeys(root.storedItem(row.itemId)) }
    var entry = ClipboardHistory.normalizeEntry(root.history[row.historyIndex])
    return { historyIndex: row.historyIndex, keys: ClipboardHistory.entryMatchKeys(entry) }
  }

  function sameSource(row, source) {
    return row.stored ? row.itemId === source.itemId : row.index === source.historyIndex
  }

  function rebuildAfterHistoryWrite(source, retainedIndex) {
    if (source && source.historyIndex !== undefined) {
      if (retainedIndex >= 0) {
        if (root.expandedSource && root.expandedSource.historyIndex === source.historyIndex)
          root.expandedSource.historyIndex = retainedIndex
        source.historyIndex = retainedIndex
      } else {
        source = null
      }
    }
    root.rebuildDisplay(source)
  }

  function rebuildDisplay(source) {
    // Rebuilding recreates every row; a rename in progress keeps its row until it ends.
    if (root.renaming) {
      if (source) root.deferredSelectionSource = source
      root.displayRebuildDeferred = true
      return
    }
    root.deferredSelectionSource = null
    root.displayRebuildDeferred = false
    var rows
    var sectioned = false
    var listsCount = 0
    var listsShown = 0
    var pinnedCount = 0
    var recentCount = 0
    var total = 0

    if (root.activeList) {
      rows = ClipboardHistory.displayRows(
        root.preparedList, root.filterText, ClipboardHistory.maxListItems, root.typeFilter
      )
      recentCount = rows.length
      total = rows.length
    } else {
      var sections = root.clipboardSections()
      rows = sections.pinned.concat(sections.lists, sections.recent)
      listsCount = sections.listsCount
      listsShown = sections.lists.length
      sectioned = sections.pinned.length > 0 || listsShown > 0
      pinnedCount = sections.pinned.length
      recentCount = sections.recentCount
      total = sections.total
    }

    // Empty the model before any count that delegates or captions bind to changes.
    displayModel.clear()
    root.listsMatchCount = listsCount
    root.listsShownCount = listsShown
    root.pinnedMatchCount = pinnedCount
    root.recentMatchCount = recentCount
    root.matchCount = total

    var followIndex = -1
    if (source) {
      followIndex = rows.findIndex(function(row) { return root.sameSource(row, source) })
      // A new pin or saved item can hide the selected history entry. In the
      // opposite direction only an open Save to list picker follows the copy.
      var fromHistory = source.historyIndex !== undefined
      if (followIndex < 0 && (fromHistory || source.allowHistoryCopy)) {
        followIndex = rows.findIndex(function(row) {
          return row.stored === fromHistory && ClipboardHistory.keysIntersect(row.matchKeys, source.keys)
        })
      }
    }
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i]
      var section = sectioned ? (row.pinned ? "pinned" : (row.stored ? "lists" : "recent")) : ""
      var color = row.colorDetails
      displayModel.append({
        entryType: row.entryType,
        fullText: row.fullText,
        previewText: row.previewText,
        name: row.name || "",
        title: row.name || row.previewText,
        subtitle: root.rowSubtitle(row) + (section === "lists" ? " · " + row.listLabel : ""),
        listLabel: row.listLabel || "",
        previewImage: row.previewImage ? Util.fileUrl(row.previewImage) : "",
        swatchColor: color ? Qt.rgba(color.red, color.green, color.blue, color.alpha) : Qt.rgba(0, 0, 0, 0),
        colorHex: color ? color.hex : "",
        colorRgb: color ? color.rgb : "",
        colorHsl: color ? color.hsl : "",
        linkDomain: row.linkDomain || "",
        linkUrl: row.linkUrl || "",
        faviconHost: row.faviconHost || "",
        path: row.path,
        mime: row.mime,
        historyIndex: row.index,
        stored: row.stored,
        itemId: row.itemId,
        pinned: row.pinned,
        section: section
      })
    }

    if (followIndex >= 0) root.selectedIndex = followIndex
    else if (displayModel.count === 0) root.selectedIndex = 0
    else if (root.selectedIndex >= displayModel.count) root.selectedIndex = displayModel.count - 1
    else if (root.selectedIndex < 0) root.selectedIndex = 0

    if (root.previewExpanded) {
      var selected = rows[root.selectedIndex]
      var expanded = root.expandedSource
      // History reloads can also replace the payload at the very same index.
      if (!selected || !ClipboardHistory.keysIntersect(selected.matchKeys, expanded.keys))
        root.closeExpandedPreview()
      else if (!root.sameSource(selected, expanded) || selected.matchKeys[0] !== expanded.keys[0])
        root.openExpandedPreview()
    }
    Qt.callLater(function() {
      if (displayModel.count > 0) resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
    })
  }

  function selectedRow() {
    if (displayModel.count === 0 || root.selectedIndex < 0 || root.selectedIndex >= displayModel.count) return null
    return displayModel.get(root.selectedIndex)
  }

  function select(delta) {
    if (displayModel.count === 0) return
    root.disarmPointer()
    if (!root.cursorActive) {
      root.cursorActive = true
      root.selectedIndex = delta < 0 ? displayModel.count - 1 : 0
    } else {
      root.selectedIndex = (root.selectedIndex + delta + displayModel.count) % displayModel.count
    }
    resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
  }

  function selectAbsolute(index) {
    if (displayModel.count === 0) return
    root.disarmPointer()
    root.cursorActive = true
    root.selectedIndex = Math.max(0, Math.min(index, displayModel.count - 1))
    resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
  }

  function setFilter(nextFilter) {
    root.filterText = nextFilter
    root.selectedIndex = 0
    root.cursorActive = true
    root.disarmPointer()
    root.rebuildDisplay()
  }

  function setTypeFilter(nextFilter) {
    if (root.typeFilters.indexOf(nextFilter) < 0) return
    root.cancelRename(false)
    root.typeFilter = nextFilter
    root.selectedIndex = 0
    root.cursorActive = true
    root.disarmPointer()
    root.rebuildDisplay()
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function ensureActiveFilterVisible() {
    var button = filterRepeater.itemAt(root.typeFilters.indexOf(root.typeFilter))
    if (!button) return
    var maxX = Math.max(0, filterBar.contentWidth - filterBar.width)
    var nextX = Math.min(filterBar.contentX, maxX)
    if (button.x < nextX) nextX = button.x
    else if (button.x + button.width > nextX + filterBar.width)
      nextX = button.x + button.width - filterBar.width
    filterBar.contentX = Math.max(0, Math.min(nextX, maxX))
  }

  function cycleTypeFilter(delta) {
    var index = root.typeFilters.indexOf(root.typeFilter)
    root.setTypeFilter(root.typeFilters[(index + delta + root.typeFilters.length) % root.typeFilters.length])
  }

  function activeListIndex() {
    if (!root.activeListId) return -1
    var lists = root.tabLists
    for (var i = 0; i < lists.length; i++) {
      if (lists[i].id === root.activeListId) return i
    }
    return -1
  }

  function ensureActiveTabVisible() {
    if (!root.hasLists) return
    // Switching resizes the old and new chips; position against the settled layout.
    tabRow.forceLayout()
    var index = root.activeListIndex()
    var button = index < 0 ? clipboardTab : listTabRepeater.itemAt(index)
    if (!button) return
    var maxX = Math.max(0, tabBar.contentWidth - tabBar.width)
    var nextX = Math.min(tabBar.contentX, maxX)
    if (button.x < nextX) nextX = button.x
    else if (button.x + button.width > nextX + tabBar.width)
      nextX = button.x + button.width - tabBar.width
    tabBar.contentX = Math.max(0, Math.min(nextX, maxX))
  }

  function selectTab(listId) {
    var nextId = String(listId || "")
    if (nextId && !ClipboardHistory.findList(root.store, nextId)) return
    root.displayRebuildDeferred = false
    root.cancelRename(false)
    if (root.clearConfirmOpen) root.cancelClearHistory(false)
    root.invalidateEntryActions()
    // The expanded preview shows a row of the old view; switching views leaves it.
    root.previewExpanded = false
    root.activeListId = nextId
    root.selectedIndex = 0
    root.cursorActive = true
    root.disarmPointer()
    root.rebuildDisplay()
    root.ensureActiveTabVisible()
    Qt.callLater(function() {
      root.ensureActiveTabVisible()
      if (root.opened && !root.actionsOpen && !root.listPickerOpen && !root.externalBusy && !root.editorOpen)
        keyCatcher.forceActiveFocus()
    })
  }

  function cycleTab(delta) {
    var lists = root.tabLists
    if (lists.length === 0) return
    var step = Number(delta) || 0
    if (step === 0) return
    var count = lists.length + 1
    var current = root.activeListIndex() + 1
    var next = ((current + step) % count + count) % count
    root.selectTab(next === 0 ? "" : lists[next - 1].id)
  }

  function disarmPointer() {
    pointerGate.reset()
  }

  function selectFromPointer(index, item, mouse) {
    if (!pointerGate.moved(item, mouse)) return
    root.cursorActive = true
    root.selectedIndex = index
  }

  function activateIndex(index) {
    if (index < 0 || index >= displayModel.count) return
    root.applySelected(displayModel.get(index))
  }

  function copyIndex(index) {
    if (index < 0 || index >= displayModel.count) return
    root.copySelected(displayModel.get(index))
  }

  function openIndex(index) {
    if (index < 0 || index >= displayModel.count) return
    root.openSelected(displayModel.get(index))
  }

  function storedItem(itemId) {
    return ClipboardHistory.findSavedItemById(root.store, itemId)
  }

  function applySelected(row) {
    if (row && row.stored) {
      root.usePinnedRow(row, "paste")
      return
    }
    if (root.historyActionBlocked()) return
    if (!row) return
    root.opened = false
    if (row.entryType === "image") {
      Quickshell.execDetached([root.omarchyPath + "/bin/omarchy-clipboard-paste-file", row.mime, row.path])
    } else {
      Quickshell.execDetached([root.omarchyPath + "/bin/omarchy-clipboard-paste-text", "--shift-insert", "--history-index", String(row.historyIndex)])
    }
  }

  function copySelected(row) {
    if (row && row.stored) {
      root.usePinnedRow(row, "copy")
      return
    }
    if (root.historyActionBlocked()) return
    if (!row) return
    root.opened = false
    if (row.entryType === "image") {
      Quickshell.execDetached([root.omarchyPath + "/bin/omarchy-clipboard-paste-file", "--copy-only", row.mime, row.path])
    } else {
      Quickshell.execDetached([root.omarchyPath + "/bin/omarchy-clipboard-paste-text", "--copy-only", "--history-index", String(row.historyIndex)])
    }
  }

  function openSelected(row) {
    if (row && row.stored) {
      root.usePinnedRow(row, "open")
      return
    }
    if (root.historyActionBlocked()) return
    if (!row) return
    if (row.linkUrl) {
      root.useText(row.linkUrl, "open")
      return
    }
    root.opened = false
    Quickshell.execDetached([root.omarchyPath + "/bin/omarchy-clipboard-open", "--history-index", String(row.historyIndex)])
  }

  // A saved item's stored payload, never a history index: saved entries may have left
  // history. Text reaches the worker on stdin only, never as an argument; images
  // use the stock file helper with the item's validated private copy.
  function usePinnedRow(row, mode) {
    var item = root.storedItem(row && row.itemId)
    if (!item) return
    var entry = item.entry
    if (entry.type === "image") {
      if (!root.validActionPath(entry.path)) {
        root.reportPinError("Pinned image path is invalid")
        return
      }
      var context = root.beginExternalAction(mode, entry.path)
      context.savedImage = true
      context.mime = entry.mime
      root.runFileOperation(context, "check", "check", [entry.path])
      return
    }
    if (typeof entry.text !== "string" || entry.text.length === 0
        || entry.text.length > ClipboardHistory.maxEntryTextLength) return
    root.useText(mode === "open" && row.linkUrl ? row.linkUrl : entry.text, mode)
  }

  function useText(text, mode) {
    root.opened = false
    var operation = mode === "open" ? "open-text" : "paste-text"
    var operands = mode === "open" ? [] : [mode === "copy" ? "copy" : "paste"]
    root.runWorkerJob(operation, operands, text, function(exitCode, output, errors) {
      // The overlay has usually closed by now: the error stays for the next open.
      if (exitCode !== 0 || output !== "ok\n")
        root.reportPinError(root.jobError("Could not use the clipboard entry", exitCode, errors))
    })
  }

  function rowText(row) {
    if (!row) return ""
    if (row.stored) {
      var item = root.storedItem(row.itemId)
      return item ? ClipboardHistory.entryText([item.entry], 0) : ""
    }
    return ClipboardHistory.entryText(root.history, row.historyIndex)
  }

  function showPendingMergeNotice() {
    if (!root.canShowMergeNotice) return
    root.pendingMergeNotice = false
    root.showFooterNotice("Merged saved items from another machine")
  }

  function showFooterNotice(message) {
    root.footerNotice = String(message || "")
    if (root.footerNotice) footerNoticeTimer.restart()
    else footerNoticeTimer.stop()
  }

  function clearFooterNotice() {
    root.footerNotice = ""
    footerNoticeTimer.stop()
  }

  function invalidateHistoryActions() {
    // Only Save to list has an entry snapshot. A list confirmation also keeps its return cursor.
    var entryPicker = root.listPickerOpen && root.listPickerMode === "save"
    root.invalidateEntryActions(entryPicker ? undefined : root.listPickerGeneration)
  }

  function invalidateEntryActions(keepListPickerGeneration) {
    if (keepListPickerGeneration !== root.listPickerGeneration) root.listPickerReturn = null
    if (root.actionsOpen && !root.actionsFromEditor) root.closeActions()
    if (root.listPickerOpen
        && (keepListPickerGeneration === undefined || keepListPickerGeneration !== root.listPickerGeneration))
      root.closeListPicker()
  }

  function isActionsShortcut(event) {
    return event.key === Qt.Key_Period && event.modifiers === Qt.ControlModifier
  }

  function isListPickerShortcut(event) {
    return event.key === Qt.Key_L && event.modifiers === Qt.ControlModifier
  }

  function isAllListsShortcut(event) {
    return event.key === Qt.Key_L && event.modifiers === (Qt.ControlModifier | Qt.ShiftModifier)
  }

  function pickerCloseShortcut(event) {
    return root.listPickerMode === "lists" ? root.isAllListsShortcut(event) : root.isListPickerShortcut(event)
  }

  function toggleActions() {
    if (root.actionsOpen) {
      root.closeActions()
      return
    }
    if (!root.opened || root.clearConfirmOpen || root.externalBusy) return
    root.cancelRename(false)
    root.closeListPicker(false)

    var catalog
    root.actionsFromEditor = root.editorOpen
    root.actionsHasEntry = false
    root.actionsActiveListId = root.activeListId
    if (root.actionsFromEditor) {
      catalog = [
        { id: "paste", label: "Paste edited text", aliases: ["insert"], shortcut: "Ctrl+Enter" },
        { id: "copy", label: "Copy edited text", aliases: ["copy only"], shortcut: "Ctrl+Shift+Enter" }
      ].concat(root.textActions)
    } else {
      var allListsAction = { id: "all-lists", label: "All lists…", aliases: ["manage lists tab order"],
        shortcut: "Ctrl+Shift+L", listCommand: true }
      var activeList = root.activeList
      var row = root.selectedRow()
      if (!row) {
        catalog = activeList
          ? [
              { id: "rename-list", label: "Rename list…", aliases: ["name title list"], listCommand: true },
              { id: "delete-list", label: "Delete list…", aliases: ["remove list"], destructive: true, listCommand: true }
            ]
          : (root.pinsStatus === "ok"
            ? [{ id: "new-list", label: "New list…", aliases: ["create add list"], listCommand: true }] : [])
        catalog.push(allListsAction)
      } else {
        if (row.stored) {
          if (!root.storedItem(row.itemId)) return
          root.actionsHasEntry = true
          root.actionsStored = true
          root.actionsStore = root.store
          root.actionsItemId = row.itemId
        } else {
          if (root.historyActionBlocked() || root.historyStatus !== "ok") return
          root.actionsHasEntry = true
          root.actionsStored = false
          root.actionsHistory = root.history
          root.actionsHistoryIndex = row.historyIndex
          root.actionsEntry = root.history[row.historyIndex]
        }
        var saveToListAction = {
          id: "save-to-list",
          label: "Save to list…",
          aliases: ["add list collection pinboard"],
          shortcut: "Ctrl+L"
        }
        catalog = []
        if (activeList || row.section === "lists") {
          if (row.pinned)
            catalog.push({ id: "unpin", label: "Unpin", aliases: ["remove pin unstick"], shortcut: "Ctrl+P" })
          else if (row.entryType !== "oversized")
            catalog.push({ id: "pin", label: "Pin", aliases: ["keep favorite stick"], shortcut: "Ctrl+P" })
          if (row.entryType !== "oversized")
            catalog.push(saveToListAction)
          catalog.push({ id: "rename", label: "Rename…", aliases: ["name title label"], shortcut: "F2" })
        } else if (row.pinned) {
          catalog.push({ id: "unpin", label: "Unpin", aliases: ["remove pin unstick"], shortcut: "Ctrl+P" })
          if (row.entryType !== "oversized")
            catalog.push(saveToListAction)
          catalog.push({ id: "rename-pin", label: "Rename pin…", aliases: ["name title label"], shortcut: "F2" })
        } else if (row.entryType !== "oversized") {
          catalog.push({ id: "pin", label: "Pin", aliases: ["keep favorite stick"], shortcut: "Ctrl+P" })
          catalog.push(saveToListAction)
          catalog.push({ id: "pin-with-name", label: "Pin with name…", aliases: ["keep favorite rename title label"] })
        }
        if (row.entryType === "link") {
          catalog.push({ id: "open-link", label: "Open in browser", aliases: ["launch URL", "visit link"], shortcut: "Alt+Enter" })
          catalog.push({ id: "copy-domain", label: "Copy domain", aliases: ["hostname host"] })
        } else if (row.entryType === "color") {
          catalog.push({ id: "copy-hex", label: "Copy hex", aliases: ["hexadecimal CSS"] })
          catalog.push({ id: "copy-rgb", label: "Copy RGB", aliases: ["rgba"] })
          catalog.push({ id: "copy-hsl", label: "Copy HSL", aliases: ["hsla"] })
          catalog.push({ id: "edit-color", label: "Edit color expression", aliases: ["modify color text"], shortcut: "Ctrl+E" })
          catalog.push({ id: "pick-color", label: "Pick screen color", aliases: ["eyedropper hyprpicker"] })
        }
        if (row.entryType === "image" || (row.entryType === "file" && row.previewImage)) {
          catalog.push({ id: "copy-image-path", label: "Copy image path", aliases: ["filename location"] })
          catalog.push({ id: "open-folder", label: "Open containing folder", aliases: ["directory reveal file manager"] })
          catalog.push({ id: "save-image", label: "Save image copy as…", aliases: ["save as export duplicate"] })
          catalog.push({ id: "edit-image", label: "Edit in Omasnap", aliases: ["annotate screenshot editor copy"] })
        }
        catalog.push({ id: "paste", label: "Paste", aliases: ["insert"], shortcut: "Enter" })
        catalog.push({ id: "copy", label: "Copy", aliases: ["copy only"], shortcut: "Shift+Enter" })
        if (row.entryType !== "oversized") {
          catalog.push({ id: "toggle-preview", label: root.previewExpanded ? "Close expanded preview" : "Expand preview",
            aliases: ["open full view larger detail"], shortcut: "Ctrl+Space" })
        }
        var textEntry = row.entryType !== "image" && row.entryType !== "oversized" && row.entryType !== "file"
        if (textEntry) {
          if (row.entryType !== "color")
            catalog.push({ id: "edit", label: "Edit text", aliases: ["modify"], shortcut: "Ctrl+E" })
          catalog = catalog.concat(root.textActions)
        } else if (row.entryType === "file") {
          // Copied file URIs can be edited as text, but are not prose to transform.
          catalog.push({ id: "edit", label: "Edit text", aliases: ["modify path URI"], shortcut: "Ctrl+E" })
        }
        catalog.push(allListsAction)
        if (activeList) {
          catalog.push({ id: "rename-list", label: "Rename list…", aliases: ["name title list"], listCommand: true })
          catalog.push({ id: "remove", label: "Remove from " + activeList.name, aliases: ["delete remove list"], shortcut: "Delete", destructive: true })
          catalog.push({ id: "delete-list", label: "Delete list…", aliases: ["remove list"], destructive: true, listCommand: true })
        } else {
          catalog.push({ id: "new-list", label: "New list…", aliases: ["create add list"], listCommand: true })
          if (row.section !== "lists") catalog.push(row.pinned
            ? { id: "remove", label: "Delete pinned entry", aliases: ["remove unpin"], shortcut: "Delete", destructive: true }
            : { id: "remove", label: "Remove entry", aliases: ["delete"], shortcut: "Delete", destructive: true })
        }
      }
    }
    root.actionsQuery = ""
    root.actionsCatalog = catalog
    root.actionsSelectedIndex = 0
    root.actionsOpen = true
    root.disarmPointer()
    Qt.callLater(function() {
      if (root.actionsOpen) actionsSearch.forceActiveFocus()
    })
  }

  function closeActions(restoreFocus) {
    if (!root.actionsOpen) return
    root.actionsOpen = false
    root.actionsQuery = ""
    root.actionsCatalog = []
    root.actionsFromEditor = false
    root.actionsHasEntry = false
    root.actionsActiveListId = ""
    root.actionsHistory = null
    root.actionsEntry = null
    root.actionsHistoryIndex = -1
    root.actionsStored = false
    root.actionsStore = null
    root.actionsItemId = ""
    root.disarmPointer()
    if (restoreFocus === false) return
    Qt.callLater(function() {
      if (!root.opened || root.actionsOpen || root.externalBusy) return
      root.restoreFocus()
    })
  }

  function restoreFocus() {
    if (root.listPickerOpen) listPickerSearch.forceActiveFocus()
    else if (root.renaming && root.renameField) root.renameField.forceActiveFocus()
    else if (root.editorOpen) textEditor.forceActiveFocus()
    else keyCatcher.forceActiveFocus()
  }

  function selectAction(delta) {
    var count = root.matchingActions.length
    if (count === 0) return
    root.actionsSelectedIndex = (root.actionsSelectedIndex + delta + count) % count
    actionsList.forceLayout()
    actionsList.positionViewAtIndex(root.actionsSelectedIndex, ListView.Contain)
  }

  function executeAction(index) {
    if (!root.actionsOpen || index < 0 || index >= root.matchingActions.length) return
    var selectedAction = root.matchingActions[index]
    var action = selectedAction.id
    var fromEditor = root.actionsFromEditor
    var targetListId = root.actionsActiveListId
    var row = root.selectedRow()
    if (fromEditor) {
      if (!root.editorOpen) {
        root.closeActions()
        return
      }
    } else if (selectedAction.listCommand) {
      if (root.activeListId !== targetListId
          || ((action === "rename-list" || action === "delete-list") && !ClipboardHistory.findList(root.store, targetListId))) {
        root.closeActions()
        return
      }
    } else if (!root.actionsHasEntry || !row || !!row.stored !== root.actionsStored
        || (root.actionsStored
          ? root.actionsStore !== root.store || root.actionsItemId !== row.itemId || !root.storedItem(row.itemId)
          : root.actionsHistory !== root.history
            || root.actionsHistoryIndex !== row.historyIndex
            || root.actionsEntry !== root.history[row.historyIndex]
            || root.historyActionBlocked())) {
      root.closeActions()
      return
    }

    root.closeActions()
    if (selectedAction.transform) {
      root.transformEditorText(action, fromEditor ? root.editorAcceptedText : root.rowText(row))
    } else if (fromEditor) {
      if (action === "paste" || action === "copy") root.finishEditing(action === "copy")
    } else if (action === "all-lists") {
      root.openAllLists()
    } else if (action === "new-list") {
      root.openListPickerCreate()
    } else if (action === "rename-list") {
      root.openListPickerRename(targetListId)
    } else if (action === "delete-list") {
      root.requestDeleteList(targetListId)
    } else if (action === "save-to-list") {
      root.openListPickerSave()
    } else if (action === "pin" || action === "unpin" || action === "pin-with-name") {
      root.togglePinAt(root.selectedIndex, action === "pin-with-name")
    } else if (action === "rename-pin" || action === "rename") {
      // closeActions above defers its focus restore to restoreFocus(), which
      // returns focus to the rename field once it exists.
      root.startRename()
    } else if (action === "paste") {
      root.applySelected(row)
    } else if (action === "copy") {
      root.copySelected(row)
    } else if (action === "toggle-preview") {
      if (root.previewExpanded) root.closeExpandedPreview()
      else root.openExpandedPreview()
    } else if (action === "open-link") {
      root.openSelected(row)
    } else if (action === "edit" || action === "edit-color") {
      root.startEditor()
    } else if (action === "copy-domain") {
      root.submitText(row.linkDomain, true)
    } else if (action === "copy-hex" || action === "copy-rgb" || action === "copy-hsl") {
      root.submitText(action === "copy-hex" ? row.colorHex : (action === "copy-rgb" ? row.colorRgb : row.colorHsl), true)
    } else if (action === "pick-color") {
      root.startColorPicker()
    } else if (action === "copy-image-path" || action === "open-folder" || action === "save-image" || action === "edit-image") {
      root.startImageAction(action, row)
    } else if (action === "remove") {
      if (root.previewExpanded) root.closeExpandedPreview()
      root.removeDisplayIndex(root.selectedIndex)
    }
  }

  function buildListPickerRows() {
    if (!root.listPickerOpen || root.listPickerMode === "rename") return []
    if (root.listPickerMode === "lists")
      return ClipboardHistory.allListsRows({ lists: root.tabLists }, root.listPickerQuery, root.history.length,
        root.activeListId, root.listPickerRevealedId)
    if (root.listPickerMode === "create") {
      var createCandidate = ClipboardHistory.normalizeListName(root.listPickerQuery)
      if (!createCandidate) return []
      return [{
        kind: "create",
        listId: "",
        name: createCandidate,
        label: "Create “" + createCandidate + "”",
        count: 0,
        checked: false
      }]
    }
    var picker = ClipboardHistory.listPickerRows(root.store, root.listPickerEffectiveItemId, root.listPickerQuery)
    var rows = []
    for (var i = 0; i < picker.rows.length; i++) {
      var r = picker.rows[i]
      rows.push({
        kind: "list",
        listId: r.listId,
        name: r.name,
        label: r.name,
        count: r.count,
        checked: r.checked
      })
    }
    if (picker.createName) {
      rows.push({
        kind: "create",
        listId: "",
        name: picker.createName,
        label: "Create “" + picker.createName + "” and add",
        count: 0,
        checked: false
      })
    }
    return rows
  }

  function openAllLists(cursor) {
    if (!root.opened || root.clearConfirmOpen || root.externalBusy || root.editorOpen) return
    root.cancelRename(false)
    root.closeActions(false)
    root.listPickerGeneration++
    root.listPickerMode = "lists"
    root.listPickerQuery = cursor ? cursor.query : ""
    root.listPickerRevealedId = cursor ? cursor.listId : ""
    root.listPickerOpen = true
    root.highlightOverviewList(cursor ? cursor.listId : root.activeListId, cursor ? cursor.index : 0)
    root.disarmPointer()
    Qt.callLater(function() {
      if (root.listPickerOpen && root.listPickerMode === "lists") {
        listPickerSearch.forceActiveFocus()
        root.positionListPickerAtSelected()
      }
    })
  }

  function highlightOverviewList(listId, fallback) {
    var rows = root.listPickerDisplayRows
    var index = rows.findIndex(function(row) { return row.kind === "list" && row.listId === listId })
    root.listPickerSelectedIndex = index >= 0 ? index : Math.max(0, Math.min(fallback, rows.length - 1))
  }

  function manageOverviewList(remove) {
    var index = root.listPickerSelectedIndex
    var row = root.listPickerDisplayRows[index]
    if (!row || !row.listId) return
    var cursor = { query: root.listPickerQuery, listId: row.listId, index: index }
    if (remove) root.requestDeleteList(row.listId)
    else root.openListPickerRename(row.listId)
    if (root.clearConfirmOpen || root.listPickerMode === "rename") root.listPickerReturn = cursor
  }

  function dismissListPicker() {
    var cursor = root.listPickerReturn
    root.closeListPicker()
    if (cursor) root.openAllLists(cursor)
  }

  function moveOverviewList(delta) {
    // A repeated key during the re-read after a failed write keeps that write's error.
    if (root.pinsReadInFlight && root.pinActionError && !root.pinActionErrorIsState) return
    if (root.pinsStatus !== "ok" && root.pinsActionBlocked()) return
    var row = root.listPickerDisplayRows[root.listPickerSelectedIndex]
    if (!row || !row.listId) return
    if (root.listPickerQuery.length) {
      root.showFooterNotice("Clear the search to reorder lists")
      return
    }
    var ids = root.tabLists.map(function(list) { return list.id })
    var moved = ClipboardHistory.movedListOrder(ids, row.listId, delta)
    if (moved === ids || root.pinsActionBlocked(true)) return
    root.pendingListOrder = moved
    root.highlightOverviewList(row.listId, root.listPickerSelectedIndex)
    root.positionListPickerAtSelected()
    root.savePendingListOrder()
  }

  function savePendingListOrder() {
    if (root.listOrderWriting || !root.pendingListOrder) return
    var ids = root.pendingListOrder
    if (root.store.lists.every(function(list, i) { return list.id === ids[i] })) {
      root.pendingListOrder = null
      return
    }
    var ordered = ClipboardHistory.setListOrder(root.store, ids)
    if (ordered.status !== "ok") {
      root.pendingListOrder = null
      root.reportPinError(ClipboardHistory.listErrorMessage(ordered.status))
      return
    }
    root.writePins(ordered.store, root.savePendingListOrder, null, { listOperation: true, listOrder: true })
  }

  function openListPickerSave() {
    if (!root.opened || root.clearConfirmOpen || root.externalBusy || root.editorOpen) return
    root.cancelRename(false)
    root.closeActions(false)
    var row = root.selectedRow()
    if (!row) return
    if (row.entryType === "oversized") {
      root.reportPinError("Oversized text cannot be saved to a list; its contents are not retained")
      return
    }
    if (root.pinsActionBlocked()) return
    if (row.stored) {
      if (!root.storedItem(row.itemId)) return
    } else {
      if (root.historyActionBlocked() || root.historyStatus !== "ok") return
      var normalized = ClipboardHistory.normalizeEntry(root.history[row.historyIndex])
      if (!normalized || normalized.oversized) return
    }

    root.clearPinActionError()
    root.listPickerGeneration++
    root.listPickerMode = "save"
    root.listPickerListId = ""
    if (row.stored) {
      root.listPickerSubtitle = row.title
      root.listPickerStored = true
      root.listPickerItemId = row.itemId
      root.listPickerHistory = null
      root.listPickerHistoryIndex = -1
      root.listPickerEntry = null
      root.listPickerImageSuffix = ""
    } else {
      root.bindListPickerToHistory(row, row.historyIndex)
    }
    root.listPickerQuery = ""
    listPickerSearch.text = ""
    root.listPickerSelectedIndex = 0
    root.listPickerOpen = true
    root.disarmPointer()
    Qt.callLater(function() {
      if (!root.listPickerOpen) return
      listPickerSearch.forceActiveFocus()
      root.positionListPickerAtSelected()
    })
  }

  function bindListPickerToHistory(row, historyIndex) {
    root.listPickerSubtitle = row.previewText
    root.listPickerHistory = root.history
    root.listPickerHistoryIndex = historyIndex
    root.listPickerEntry = root.history[historyIndex]
    root.listPickerImageSuffix = row.entryType === "image" ? root.imageSuffix(row) : ""
    root.listPickerItemId = ""
    root.listPickerStored = false
  }

  function openListPickerCreate() {
    if (!root.opened || root.clearConfirmOpen || root.externalBusy || root.editorOpen) return
    root.cancelRename(false)
    root.closeActions(false)
    if (root.pinsActionBlocked()) return
    root.clearPinActionError()
    root.listPickerGeneration++
    root.listPickerMode = "create"
    root.listPickerStored = false
    root.listPickerItemId = ""
    root.listPickerSubtitle = ""
    root.listPickerHistory = null
    root.listPickerHistoryIndex = -1
    root.listPickerEntry = null
    root.listPickerImageSuffix = ""
    root.listPickerListId = ""
    root.listPickerQuery = ""
    listPickerSearch.text = ""
    root.listPickerSelectedIndex = 0
    root.listPickerOpen = true
    root.disarmPointer()
    Qt.callLater(function() {
      if (root.listPickerOpen) listPickerSearch.forceActiveFocus()
    })
  }

  function openListPickerRename(listId) {
    if (!root.opened || root.clearConfirmOpen || root.externalBusy || root.editorOpen) return
    root.cancelRename(false)
    root.closeActions(false)
    var list = ClipboardHistory.findList(root.store, listId || root.activeListId)
    if (!list) return
    if (root.pinsActionBlocked(root.listPickerMode === "lists")) return
    root.clearPinActionError()
    root.listPickerGeneration++
    root.listPickerMode = "rename"
    root.listPickerStored = false
    root.listPickerItemId = ""
    root.listPickerSubtitle = list.name
    root.listPickerHistory = null
    root.listPickerHistoryIndex = -1
    root.listPickerEntry = null
    root.listPickerImageSuffix = ""
    root.listPickerListId = list.id
    root.listPickerQuery = list.name
    listPickerSearch.text = list.name
    root.listPickerSelectedIndex = 0
    root.listPickerOpen = true
    root.disarmPointer()
    Qt.callLater(function() {
      if (!root.listPickerOpen) return
      listPickerSearch.forceActiveFocus()
      listPickerSearch.selectAll()
    })
  }

  function closeListPicker(shouldRestoreFocus) {
    if (!root.listPickerOpen) return
    root.listPickerGeneration++
    root.listPickerOpen = false
    root.listPickerRevealedId = ""
    root.listPickerReturn = null
    root.listPickerMode = "save"
    root.listPickerQuery = ""
    listPickerSearch.text = ""
    root.listPickerSelectedIndex = 0
    root.listPickerStored = false
    root.listPickerItemId = ""
    root.listPickerSubtitle = ""
    root.listPickerHistory = null
    root.listPickerHistoryIndex = -1
    root.listPickerEntry = null
    root.listPickerImageSuffix = ""
    root.listPickerListId = ""
    root.disarmPointer()
    if (shouldRestoreFocus === false) return
    Qt.callLater(function() {
      if (!root.opened || root.actionsOpen || root.listPickerOpen || root.externalBusy) return
      root.restoreFocus()
    })
  }

  function positionListPickerAtSelected() {
    if (root.listPickerDisplayRows.length === 0) return
    listPickerList.forceLayout()
    listPickerList.positionViewAtIndex(root.listPickerSelectedIndex, ListView.Contain)
  }

  function selectListPickerRow(delta) {
    var count = root.listPickerDisplayRows.length
    if (count === 0) return
    root.listPickerSelectedIndex = (root.listPickerSelectedIndex + delta + count) % count
    root.positionListPickerAtSelected()
  }

  // Runs when a Shift+Enter write has finished. The highlight and the query selection
  // are restored only if the user has not moved or typed since submitting.
  function afterShiftEnterWrite(targetListId, submittedQuery, submittedIndex) {
    if (!root.listPickerOpen) return
    if (root.listPickerQuery !== submittedQuery) return
    if (root.listPickerSelectedIndex !== submittedIndex) {
      root.positionListPickerAtSelected()
      return
    }
    var rows = root.listPickerDisplayRows
    var found = -1
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].kind === "list" && rows[i].listId === targetListId) {
        found = i
        break
      }
    }
    if (found >= 0) root.listPickerSelectedIndex = found
    else if (rows.length === 0) root.listPickerSelectedIndex = 0
    else if (root.listPickerSelectedIndex >= rows.length) root.listPickerSelectedIndex = rows.length - 1
    listPickerSearch.forceActiveFocus()
    if (listPickerSearch.text.length > 0) listPickerSearch.selectAll()
    root.positionListPickerAtSelected()
    Qt.callLater(function() {
      if (!root.listPickerOpen) return
      listPickerSearch.forceActiveFocus()
      if (listPickerSearch.text.length > 0) listPickerSearch.selectAll()
      root.positionListPickerAtSelected()
    })
  }

  function listPickerSnapshotValid() {
    if (!root.listPickerOpen || root.listPickerMode !== "save") return false
    if (root.listPickerStored) return !!root.storedItem(root.listPickerItemId)
    return root.listPickerHistory === root.history
      && root.listPickerHistoryIndex >= 0
      && root.listPickerHistoryIndex < root.history.length
      && root.listPickerEntry === root.history[root.listPickerHistoryIndex]
      && !root.historyWritePending
      && !root.historyReadPending
      && !root.historyReadInFlight
      && root.historyStatus === "ok"
  }

  function activateListPicker(keepOpen) {
    if (!root.listPickerOpen) return

    if (root.listPickerMode === "lists") {
      var overviewRow = root.listPickerDisplayRows[root.listPickerSelectedIndex]
      if (!overviewRow) return
      if (overviewRow.kind === "list") {
        root.closeListPicker(false)
        root.selectTab(overviewRow.listId)
        return
      }
      if (overviewRow.kind === "new") {
        root.openListPickerCreate()
        return
      }
    }
    // Both create rows use the New list card's validation, write, and tab switch.
    if (root.listPickerMode === "create" || root.listPickerMode === "lists") {
      if (root.pinsActionBlocked()) return
      var createName = ClipboardHistory.normalizeListName(root.listPickerQuery)
      var createdOnly = ClipboardHistory.createList(root.store, root.listPickerQuery, {
        createdAt: new Date().toISOString()
      })
      if (createdOnly.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(createdOnly.status, createName))
        return
      }
      var createdSerialized = ClipboardHistory.serializeStore(createdOnly.store)
      if (createdSerialized.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(createdSerialized.status, createName))
        return
      }
      var createdListId = createdOnly.listId
      var createOpening = root.openGeneration
      root.closeListPicker()
      root.writePins(createdOnly.store, function() {
        if (root.opened && root.openGeneration === createOpening) root.selectTab(createdListId)
      }, null, { listOperation: true, listName: createName })
      return
    }

    if (root.listPickerMode === "rename") {
      var renameTarget = ClipboardHistory.findList(root.store, root.listPickerListId)
      if (!renameTarget) {
        root.closeListPicker()
        return
      }
      var nextListName = ClipboardHistory.normalizeListName(root.listPickerQuery)
      if (nextListName === renameTarget.name) {
        root.clearPinActionError()
        root.dismissListPicker()
        return
      }
      if (root.pinsActionBlocked()) return
      var renameStatus = ClipboardHistory.listNameStatus(root.store, root.listPickerQuery, renameTarget.id)
      if (renameStatus !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(renameStatus, nextListName))
        return
      }
      var renamedList = ClipboardHistory.renameList(root.store, renameTarget.id, root.listPickerQuery)
      if (renamedList.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(renamedList.status, nextListName))
        return
      }
      var renamedSerialized = ClipboardHistory.serializeStore(renamedList.store)
      if (renamedSerialized.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(renamedSerialized.status, nextListName))
        return
      }
      root.dismissListPicker()
      root.writePins(renamedList.store, null, null, { listOperation: true, listName: nextListName,
        keepListPickerGeneration: root.listPickerOpen ? root.listPickerGeneration : undefined })
      return
    }

    if (!root.listPickerSnapshotValid()) {
      root.closeListPicker()
      return
    }
    var rows = root.listPickerDisplayRows
    if (rows.length === 0) {
      root.reportPinError(ClipboardHistory.listErrorMessage("name-empty"))
      return
    }
    var rowIndex = root.listPickerSelectedIndex
    if (rowIndex < 0 || rowIndex >= rows.length) return
    var choice = rows[rowIndex]
    if (root.pinsActionBlocked()) return

    var stayOpen = keepOpen === true
    var submittedQuery = root.listPickerQuery
    var submittedIndex = root.listPickerSelectedIndex
    var generation = root.listPickerGeneration
    var currentItemId = root.listPickerEffectiveItemId

    var opening = root.openGeneration
    function afterAdd(targetId, name) {
      if (!root.opened || root.openGeneration !== opening) return
      if (stayOpen) {
        root.showFooterNotice(choice.kind === "create" ? "Created " + name + " and added the entry" : "Added to " + name)
        if (root.listPickerOpen && root.listPickerGeneration === generation)
          root.afterShiftEnterWrite(targetId, submittedQuery, submittedIndex)
      } else {
        // selectTab selects the first visible row. Adds prepend to the list, so that is
        // the added item unless the query or type filter hides it.
        root.selectTab(targetId)
        var target = ClipboardHistory.findList(root.store, targetId)
        var selected = root.selectedRow()
        var addedShown = !!(target && target.items.length && selected && selected.stored
          && selected.itemId === target.items[0])
        root.showFooterNotice("Added to " + name + (addedShown ? " · F2 names it" : ""))
      }
    }

    if (choice.kind === "create") {
      var candidateName = choice.name
      var candidateStatus = ClipboardHistory.listNameStatus(root.store, candidateName)
      if (candidateStatus !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(candidateStatus, candidateName))
        return
      }
      var now = new Date().toISOString()
      var createdWithEntry = ClipboardHistory.createList(root.store, candidateName, { createdAt: now })
      if (createdWithEntry.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(createdWithEntry.status, candidateName))
        return
      }
      var createdName = ClipboardHistory.normalizeListName(candidateName)
      var createdId = createdWithEntry.listId

      if (currentItemId) {
        var addedSaved = ClipboardHistory.addItemToList(createdWithEntry.store, createdId, currentItemId)
        if (addedSaved.status !== "ok") {
          root.reportPinError(ClipboardHistory.listErrorMessage(addedSaved.status, createdName))
          return
        }
        var savedSer = ClipboardHistory.serializeStore(addedSaved.store)
        if (savedSer.status !== "ok") {
          root.reportPinError(ClipboardHistory.listErrorMessage(savedSer.status, createdName))
          return
        }
        if (!stayOpen) root.closeListPicker()
        root.writePins(addedSaved.store, function() {
          afterAdd(createdId, createdName)
        }, null, {
          listOperation: true,
          listName: createdName,
          keepListPickerGeneration: stayOpen ? generation : -1
        })
        return
      }

      var createEntry = ClipboardHistory.normalizeEntry(root.listPickerEntry)
      if (!createEntry || createEntry.oversized) {
        root.reportPinError(ClipboardHistory.listErrorMessage("invalid", createdName))
        return
      }
      if (createEntry.type !== "image") {
        var addedText = ClipboardHistory.addEntryToList(createdWithEntry.store, createdId, createEntry, { savedAt: now })
        if (addedText.status !== "ok") {
          root.reportPinError(ClipboardHistory.listErrorMessage(addedText.status, createdName))
          return
        }
        var textSer = ClipboardHistory.serializeStore(addedText.store)
        if (textSer.status !== "ok") {
          root.reportPinError(ClipboardHistory.listErrorMessage(textSer.status, createdName))
          return
        }
        if (!stayOpen) root.closeListPicker()
        root.writePins(addedText.store, function() {
          afterAdd(createdId, createdName)
        }, null, {
          listOperation: true,
          listName: createdName,
          keepListPickerGeneration: stayOpen ? generation : -1
        })
        return
      }

      if (root.store.items.length >= ClipboardHistory.maxSavedItems) {
        root.reportPinError(ClipboardHistory.listErrorMessage("items-full", createdName))
        return
      }
      var createSuffix = root.listPickerImageSuffix
      if (!root.validActionPath(createEntry.path) || !createSuffix) {
        root.reportPinError("Saving an image requires a valid local image path")
        return
      }
      if (!stayOpen) root.closeListPicker()
      root.publishSavedImage(
        createEntry,
        createSuffix,
        "Saving an image requires a valid local image path",
        "Could not copy the image for saving",
        function(copiedEntry, imageSource, copy) {
          var savedTime = new Date().toISOString()
          var createdAfterCopy = ClipboardHistory.createList(root.store, createdName, { createdAt: savedTime })
          if (createdAfterCopy.status !== "ok") {
            root.reportPinError(ClipboardHistory.listErrorMessage(createdAfterCopy.status, createdName))
            root.releasePinnedImage(copy)
            return
          }
          var addedImage = ClipboardHistory.addEntryToList(createdAfterCopy.store, createdAfterCopy.listId, copiedEntry, {
            savedAt: savedTime,
            sourcePath: imageSource
          })
          if (addedImage.status !== "ok") {
            root.reportPinError(ClipboardHistory.listErrorMessage(addedImage.status, createdName))
            root.releasePinnedImage(copy)
            return
          }
          var finalListId = createdAfterCopy.listId
          root.writePins(addedImage.store, function() {
            afterAdd(finalListId, createdName)
          }, function() {
            root.releasePinnedImage(copy)
          }, {
            listOperation: true,
            listName: createdName,
            keepListPickerGeneration: stayOpen ? generation : -1
          })
        }
      )
      return
    }

    var targetList = ClipboardHistory.findList(root.store, choice.listId)
    if (!targetList) {
      root.closeListPicker()
      return
    }
    var listTitle = targetList.name
    var listId = targetList.id

    if (choice.checked) {
      var removed = ClipboardHistory.removeFromList(root.store, listId, currentItemId)
      if (removed.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(removed.status, listTitle))
        return
      }
      var removedSer = ClipboardHistory.serializeStore(removed.store)
      if (removedSer.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(removedSer.status, listTitle))
        return
      }
      if (!stayOpen) root.closeListPicker()
      root.writePins(removed.store, function() {
        root.showFooterNotice("Removed from " + listTitle)
        if (displayModel.count === 0) root.cursorActive = false
        if (stayOpen && root.listPickerOpen && root.listPickerGeneration === generation)
          root.afterShiftEnterWrite(listId, submittedQuery, submittedIndex)
      }, null, {
        listOperation: true,
        listName: listTitle,
        keepListPickerGeneration: stayOpen ? generation : -1
      })
      return
    }

    if (currentItemId) {
      var addedExisting = ClipboardHistory.addItemToList(root.store, listId, currentItemId)
      if (addedExisting.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(addedExisting.status, listTitle))
        return
      }
      var existingSer = ClipboardHistory.serializeStore(addedExisting.store)
      if (existingSer.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(existingSer.status, listTitle))
        return
      }
      if (!stayOpen) root.closeListPicker()
      root.writePins(addedExisting.store, function() {
        afterAdd(listId, listTitle)
      }, null, {
        listOperation: true,
        listName: listTitle,
        keepListPickerGeneration: stayOpen ? generation : -1
      })
      return
    }

    var entry = ClipboardHistory.normalizeEntry(root.listPickerEntry)
    if (!entry || entry.oversized) {
      root.reportPinError(ClipboardHistory.listErrorMessage("invalid", listTitle))
      return
    }
    if (entry.type !== "image") {
      var addedNew = ClipboardHistory.addEntryToList(root.store, listId, entry, {
        savedAt: new Date().toISOString()
      })
      if (addedNew.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(addedNew.status, listTitle))
        return
      }
      var newSer = ClipboardHistory.serializeStore(addedNew.store)
      if (newSer.status !== "ok") {
        root.reportPinError(ClipboardHistory.listErrorMessage(newSer.status, listTitle))
        return
      }
      if (!stayOpen) root.closeListPicker()
      root.writePins(addedNew.store, function() {
        afterAdd(listId, listTitle)
      }, null, {
        listOperation: true,
        listName: listTitle,
        keepListPickerGeneration: stayOpen ? generation : -1
      })
      return
    }

    if (targetList.items.length >= ClipboardHistory.maxListItems) {
      root.reportPinError(ClipboardHistory.listErrorMessage("list-full", listTitle))
      return
    }
    if (root.store.items.length >= ClipboardHistory.maxSavedItems) {
      root.reportPinError(ClipboardHistory.listErrorMessage("items-full", listTitle))
      return
    }
    var imageSuffix = root.listPickerImageSuffix
    if (!root.validActionPath(entry.path) || !imageSuffix) {
      root.reportPinError("Saving an image requires a valid local image path")
      return
    }
    if (!stayOpen) root.closeListPicker()
    root.publishSavedImage(
      entry,
      imageSuffix,
      "Saving an image requires a valid local image path",
      "Could not copy the image for saving",
      function(copiedImage, imageSource, copy) {
        var addedImg = ClipboardHistory.addEntryToList(root.store, listId, copiedImage, {
          savedAt: new Date().toISOString(),
          sourcePath: imageSource
        })
        if (addedImg.status !== "ok") {
          root.reportPinError(ClipboardHistory.listErrorMessage(addedImg.status, listTitle))
          root.releasePinnedImage(copy)
          return
        }
        root.writePins(addedImg.store, function() {
          afterAdd(listId, listTitle)
        }, function() {
          root.releasePinnedImage(copy)
        }, {
          listOperation: true,
          listName: listTitle,
          keepListPickerGeneration: stayOpen ? generation : -1
        })
      }
    )
  }

  function validActionPath(path) {
    return typeof path === "string" && path.length > 0 && path.length <= ClipboardHistory.maxImagePathLength
      && path.charAt(0) === "/" && !/[\u0000\r\n]/.test(path)
  }

  function imageSuffix(row) {
    if (ClipboardHistory.isImagePath(row.path))
      return row.path.slice(row.path.lastIndexOf(".") + 1).toLowerCase()
    var suffix = String(row.mime || "").slice(6)
    return ClipboardHistory.isImagePath("image." + suffix) ? suffix : ""
  }

  function cancelExternalAction() {
    var context = root.externalContext
    var job = root.externalJob
    root.externalGeneration++
    root.externalContext = null
    root.externalJob = null
    root.externalBusy = false
    if (context && context.kind === "pick-color" && job && job.running) job.signal(15)
    if (saveImageDialog.visible) saveImageDialog.close()
  }

  function beginExternalAction(kind, path, suffix) {
    root.cancelExternalAction()
    root.closeActions(false)
    root.closeListPicker(false)
    root.historyError = ""
    root.editorError = ""
    var context = { generation: root.externalGeneration, kind: kind, path: path || "", suffix: suffix || "" }
    root.externalContext = context
    root.externalBusy = true
    return context
  }

  function externalActionCurrent(context) {
    return context && root.opened && root.externalContext
      && context.generation === root.externalGeneration
  }

  function finishExternalAction(context, error, closeOverlay) {
    if (!root.externalActionCurrent(context)) return
    root.externalContext = null
    root.externalJob = null
    root.externalBusy = false
    if (error) root.reportTextError(error)
    if (closeOverlay) {
      root.close()
      return
    }
    Qt.callLater(function() {
      if (!root.opened || root.externalBusy || context.generation !== root.externalGeneration) return
      root.restoreFocus()
    })
  }

  function runExternalProcess(context, phase, command) {
    if (!root.externalActionCurrent(context)) return
    // env reports missing executables through a normal exit instead of leaving a failed QProcess start.
    var job = externalProcessComponent.createObject(root, {
      request: context, phase: phase, command: ["/usr/bin/env"].concat(command)
    })
    if (!job) {
      root.finishExternalAction(context, "Could not start clipboard action", false)
      return
    }
    root.externalJob = job
    job.requested = true
    job.running = true
  }

  function filesHelper() {
    return ClipboardHistory.decodeFileUri(String(Qt.resolvedUrl("ClipboardFiles.sh")))
  }

  function faviconHelper() {
    return ClipboardHistory.decodeFileUri(String(Qt.resolvedUrl("ClipboardFavicon.py")))
  }

  function faviconState(host) {
    return host && Object.prototype.hasOwnProperty.call(root.faviconStates, host) ? root.faviconStates[host] : null
  }

  // A file URL only for a validated basename inside the validated cache directory.
  // REVISION is faviconRevision, so bindings re-evaluate when the map changes.
  function faviconSource(host, revision) {
    var state = root.faviconState(host)
    if (!state || state.status !== "ok" || !root.faviconDirectory || !ClipboardHistory.validFaviconFile(state.file)) return ""
    return Util.fileUrl(root.faviconDirectory + "/" + state.file)
  }

  // "dark", "light", or "" for a loaded favicon; REVISION as in faviconSource.
  function faviconTone(host, revision) {
    var state = root.faviconState(host)
    return state && state.status === "ok" ? state.tone : ""
  }

  // A plate color for HOST's favicon on SURFACE ("row", "selected", "preview"), or
  // transparent when it reads without one.
  function faviconPlateColor(host, revision, colors, surface) {
    var plate = ClipboardHistory.faviconPlate(root.faviconTone(host, revision), colors, surface)
    return plate ? Qt.rgba(plate.r, plate.g, plate.b, plate.a) : "transparent"
  }

  function faviconKnown(host) {
    var state = root.faviconState(host)
    return !!state && Date.now() < state.expires
  }

  function setFaviconState(host, result) {
    var states = root.faviconStates
    if (!Object.prototype.hasOwnProperty.call(states, host) && Object.keys(states).length >= root.faviconMapLimit) states = {}
    states[host] = {
      status: result.status, file: result.file, tone: result.tone || "",
      expires: Date.now() + root.faviconLifetimes[result.status]
    }
    root.faviconStates = states
    root.faviconRevision++
  }

  function scheduleFaviconScan() {
    if (root.opened && root.faviconDirectory && !faviconScanTimer.running) faviconScanTimer.start()
  }

  // Queue the link rows whose delegates intersect the visible list area, top to
  // bottom. Cache-buffer delegates lie outside it; hosts that scrolled away before
  // their turn drop out of the queue and are asked for again when they return.
  function scanVisibleFavicons() {
    if (!root.opened || !root.faviconDirectory) return
    var top = resultList.contentY
    var bottom = top + resultList.height
    var items = resultList.contentItem.children
    var found = []
    for (var i = 0; i < items.length; i++) {
      var item = items[i]
      if (!item || !item.visible || !item.faviconHost || item.index === undefined) continue
      if (item.index < 0 || item.index >= displayModel.count || displayModel.get(item.index).faviconHost !== item.faviconHost) continue
      if (item.y + item.height <= top || item.y >= bottom) continue
      found.push({ y: item.y, host: item.faviconHost })
    }
    found.sort(function(a, b) { return a.y - b.y })
    var queue = []
    for (var j = 0; j < found.length && queue.length < root.faviconQueueLimit; j++) {
      var host = found[j].host
      if (host === root.faviconJobHost || root.faviconKnown(host) || queue.indexOf(host) >= 0) continue
      queue.push(host)
    }
    root.faviconQueue = queue
    root.startNextFavicon()
  }

  function startNextFavicon() {
    if (root.faviconJob || !root.opened) return
    var queue = root.faviconQueue.slice()
    var host = ""
    while (queue.length > 0 && !host) {
      var next = queue.shift()
      if (!root.faviconKnown(next)) host = next
    }
    root.faviconQueue = queue
    if (!host) return
    var generation = root.faviconGeneration
    // The host travels on standard input; argv holds only fixed flags.
    var job = externalProcessComponent.createObject(root, {
      phase: "favicon",
      input: host + "\n",
      timeout: root.faviconTimeout,
      // env reports a missing interpreter through its exit status, like the other jobs.
      command: ["/usr/bin/env", "/usr/bin/python3", "-I", "-S", "-B", root.faviconHelper(), "fetch"],
      callback: function(exitCode, output, errors) { root.finishFavicon(generation, host, exitCode, output) }
    })
    if (!job) {
      root.setFaviconState(host, { status: "retry", file: "", tone: "" })
      return
    }
    root.faviconJob = job
    root.faviconJobHost = host
    job.requested = true
    job.running = true
  }

  function finishFavicon(generation, host, exitCode, output) {
    if (generation !== root.faviconGeneration) return
    root.faviconJob = null
    root.faviconJobHost = ""
    root.setFaviconState(host, ClipboardHistory.faviconResult(exitCode, output))
    Qt.callLater(root.startNextFavicon)
  }

  // Closing the overlay stops the helper and clears the queue; the map is kept.
  function stopFavicons() {
    var job = root.faviconJob
    root.faviconGeneration++
    root.faviconJob = null
    root.faviconJobHost = ""
    root.faviconQueue = []
    faviconScanTimer.stop()
    if (job && job.running) job.signal(9)
  }

  function runFileOperation(context, phase, operation, operands) {
    root.runExternalProcess(context, phase, ["bash", root.filesHelper(), operation].concat(operands))
  }

  function startColorPicker() {
    var context = root.beginExternalAction("pick-color")
    root.runExternalProcess(context, "picker", ["hyprpicker", "--format", "hex", "--no-fancy"])
  }

  function startImageAction(kind, row) {
    var suffix = root.imageSuffix(row)
    if (!root.validActionPath(row.path) || !suffix) {
      root.reportTextError("Image action requires a valid local image path")
      return
    }
    var context = root.beginExternalAction(kind, row.path, suffix)
    context.savedImage = row.stored && row.entryType === "image"
    if (kind === "edit-image" && !context.savedImage)
      root.runFileOperation(context, "editor", "edit", [context.path, context.suffix])
    else
      root.runFileOperation(context, "check", "check", [context.path])
  }

  function setImageFileStatus(path, status) {
    var url = String(Util.fileUrl(path))
    if ((root.missingImageUrls[url] || "") === status) return
    var updated = Object.assign({}, root.missingImageUrls)
    if (status) updated[url] = status
    else delete updated[url]
    root.missingImageUrls = updated
  }

  function externalProcessFinished(context, phase, exitCode, output, errors) {
    if (!root.externalActionCurrent(context)) return
    if (phase === "picker" && !output.trim() && !errors.trim() && (exitCode === 0 || exitCode === 2)) {
      root.finishExternalAction(context, "", false)
      return
    }
    if (phase === "check" && context.savedImage) {
      if (exitCode === 3) {
        root.setImageFileStatus(context.path, "missing")
        root.finishExternalAction(context, "", false)
        root.reportPinError(root.imageSyncError, true)
        return
      }
      if (root.pinActionError === root.imageSyncError) root.clearPinActionError()
      root.setImageFileStatus(context.path, exitCode === 0 ? "" : "unavailable")
    }
    if (exitCode !== 0) {
      var detail = errors.trim().replace(/\s+/g, " ").slice(0, 500)
      root.finishExternalAction(context, "Clipboard action failed" + (detail ? ": " + detail : " (exit " + exitCode + ")"), false)
      return
    }
    if (phase === "check" && context.savedImage) {
      if (context.kind === "edit-image") {
        root.runFileOperation(context, "editor", "edit", [context.path, context.suffix])
        return
      }
      if (["paste", "copy", "open"].indexOf(context.kind) >= 0) {
        var command = [root.omarchyPath + "/bin/omarchy-clipboard-paste-file"]
        if (context.kind === "copy") command.push("--copy-only")
        command = context.kind === "open" ? ["omasnap", "--notify", context.path] : command.concat([context.mime, context.path])
        root.finishExternalAction(context, "", true)
        Quickshell.execDetached(command)
        return
      }
    }
    if (phase === "picker") {
      var color = ClipboardHistory.colorDetails(output.trim())
      root.finishExternalAction(context, color ? "" : "Color picker returned an invalid color", false)
      if (color) root.openEditorText(color.hex)
    } else if (phase === "check" && context.kind === "copy-image-path") {
      root.finishExternalAction(context, "", false)
      root.submitText(context.path, true)
    } else if (phase === "check" && context.kind === "open-folder") {
      var directory = context.path.slice(0, context.path.lastIndexOf("/")) || "/"
      root.runExternalProcess(context, "folder", ["xdg-open", directory])
    } else if (phase === "check" && context.kind === "save-image") {
      saveImageDialog.actionRequest = context
      saveImageDialog.defaultSuffix = context.suffix
      saveImageDialog.nameFilters = [context.suffix.toUpperCase() + " images (*." + context.suffix + ")"]
      saveImageDialog.currentFolder = Util.fileUrl(Quickshell.env("HOME") + "/Pictures")
      saveImageDialog.selectedFile = Util.fileUrl(Quickshell.env("HOME") + "/Pictures/Clipboard image." + context.suffix)
      saveImageDialog.open()
    } else {
      // Omasnap leaves a floating preview or pin after Save/Copy; do not cover it again.
      root.finishExternalAction(context, "", phase === "folder" || phase === "editor")
    }
  }

  function saveImageCopy(context, fileUrl) {
    if (!root.externalActionCurrent(context)) return
    var destination = ClipboardHistory.decodeFileUri(String(fileUrl))
    if (!root.validActionPath(destination) || !destination.toLowerCase().endsWith("." + context.suffix)) {
      root.finishExternalAction(context, "Choose a local ." + context.suffix + " destination; image copies are not converted", false)
      return
    }
    root.runFileOperation(context, "copy", "copy", [context.path, destination])
  }

  function openExpandedPreview() {
    var row = root.selectedRow()
    if (!row) return
    if (row.entryType === "oversized") {
      root.historyError = "Oversized clipboard text cannot be previewed"
      return
    }

    root.expandedSource = root.selectedSource()
    root.expandedKind = row.colorHex ? "color" : (row.previewImage ? "image" : "text")
    root.expandedImage = row.previewImage || ""
    root.expandedColor = row.colorHex ? {
      swatchColor: row.swatchColor,
      colorHex: row.colorHex,
      colorRgb: row.colorRgb,
      colorHsl: row.colorHsl
    } : null
    root.expandedText = ""
    root.expandedTruncated = false
    root.expandedTotalLength = 0

    if (root.expandedKind === "text") {
      var item = row.stored ? root.storedItem(row.itemId) : null
      var preview = row.stored
        ? ClipboardHistory.textPreview(item ? [item.entry] : [], 0, 65536)
        : ClipboardHistory.textPreview(root.history, row.historyIndex, 65536)
      root.expandedText = preview.text
      root.expandedTruncated = preview.truncated
      root.expandedTotalLength = preview.totalLength
    }

    root.previewExpanded = true
    expandedTextScroll.contentY = 0
    Qt.callLater(root.focusAfterPreviewChange)
  }

  function closeExpandedPreview() {
    root.previewExpanded = false
    Qt.callLater(root.focusAfterPreviewChange)
  }

  function focusAfterPreviewChange() {
    if (root.opened && !root.listPickerOpen && !root.actionsOpen && !root.clearConfirmOpen
        && !root.editorOpen && !root.externalBusy && !root.renaming)
      keyCatcher.forceActiveFocus()
  }

  function startEditor() {
    var row = root.selectedRow()
    if (!row || row.entryType === "image") return
    if (row.entryType === "oversized") {
      root.historyError = "Oversized clipboard text cannot be edited"
      return
    }

    root.openEditorText(root.rowText(row))
  }

  function reportTextError(message) {
    if (root.editorOpen) root.editorError = message
    else root.historyError = message
  }

  function transformEditorText(action, text) {
    var result = ClipboardHistory.transformText(text, action)
    if (result.status !== "ok") {
      root.reportTextError(result.status === "oversized"
        ? "Transformation exceeds the 1 MiB limit; draft unchanged"
        : "Could not transform clipboard text")
      return
    }
    root.openEditorText(result.text)
  }

  function openEditorText(text) {
    if (typeof text !== "string" || text.length > ClipboardHistory.maxEntryTextLength) {
      root.reportTextError("Clipboard text exceeds the 1 MiB limit")
      return
    }
    root.previewExpanded = false
    root.editorError = ""
    root.editorAcceptedText = text
    root.editorOpen = true
    // TextEdit normalizes paragraph separators; retain the complete draft until a user edit.
    root.editorTextGuardActive = true
    textEditor.text = text
    root.editorDisplayText = textEditor.text
    root.editorTextGuardActive = false
    editorScroll.contentY = 0
    Qt.callLater(function() {
      if (!root.opened || !root.editorOpen || root.externalBusy) return
      textEditor.forceActiveFocus()
      textEditor.cursorPosition = textEditor.length
    })
  }

  function cancelEditedHistoryAction() {
    root.pendingEditedAction = false
    root.pendingEditedCopyOnly = false
  }

  function closeEditor() {
    root.cancelEditedHistoryAction()
    root.editorOpen = false
    root.editorError = ""
    root.editorAcceptedText = ""
    root.editorDisplayText = ""
    textEditor.text = ""
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function finishEditing(copyOnly) {
    root.submitText(root.editorAcceptedText, copyOnly)
  }

  function submitText(text, copyOnly) {
    if (root.historyActionBlocked()) {
      root.reportTextError(root.historyError)
      return
    }
    if (root.historyStatus !== "ok") {
      root.reportTextError("Clipboard history is unavailable; press Ctrl+R before saving")
      return
    }

    if (typeof text !== "string" || text.trim().length === 0) {
      root.reportTextError("Clipboard text cannot be blank")
      return
    }
    if (text.length > ClipboardHistory.maxEntryTextLength) {
      root.reportTextError("Clipboard text exceeds the 1 MiB limit")
      return
    }
    if (root.pendingEditedSave) {
      root.reportTextError("Clipboard operation already in progress")
      return
    }

    var existingIndex = ClipboardHistory.findTextIndex(root.history, text)
    if (existingIndex === 0) {
      var row = { entryType: "text", historyIndex: 0 }
      root.editorOpen = false
      root.editorError = ""
      root.editorAcceptedText = ""
      textEditor.text = ""
      if (copyOnly) root.copySelected(row)
      else root.applySelected(row)
      return
    }

    var source = root.selectedSource()
    var added = ClipboardHistory.addEntry(
      root.history,
      { type: "text", text: text },
      root.historyLimit,
      source ? source.historyIndex : undefined
    )
    if (added.status !== "ok") {
      root.reportTextError(added.containsOversized
        ? "History with oversized entries can only be cleared or changed in the stock manager"
        : (added.status === "oversized"
          ? "Clipboard history exceeds its size limit"
          : "Clipboard history is invalid"))
      return
    }

    var previousHistory = root.history
    root.history = added.entries
    root.editorError = ""
    if (!root.saveHistory()) {
      root.history = previousHistory
      root.rebuildDisplay()
      root.reportTextError(root.historyError || "Could not save clipboard text")
      return
    }

    root.pendingEditedCopyOnly = copyOnly
    root.pendingEditedAction = true
    root.pendingEditedSave = true
    // Escape can return to the list while confirmation of the insertion is pending.
    root.rebuildAfterHistoryWrite(source, added.retainedIndex)
  }

  function completeEditedHistoryAction() {
    if (!root.pendingEditedSave) return

    var shouldInvoke = root.pendingEditedAction
    var copyOnly = root.pendingEditedCopyOnly
    root.pendingEditedSave = false
    root.pendingEditedAction = false
    root.pendingEditedCopyOnly = false
    if (!shouldInvoke) return

    var command = [root.omarchyPath + "/bin/omarchy-clipboard-paste-text"]
    if (copyOnly) command.push("--copy-only")
    command.push("--history-index", "0")

    root.editorOpen = false
    root.editorError = ""
    textEditor.text = ""
    root.opened = false
    Quickshell.execDetached(command)
  }

  function pinsStatusMessage(status) {
    if (status === "oversized") return "Pins file exceeds its limits; pinning is disabled until it is fixed"
    if (status === "unreadable") return "Pins file is unreadable; pinning is disabled until it is fixed"
    return "Pins file is invalid; pinning is disabled until it is fixed"
  }

  function jobError(prefix, exitCode, errors) {
    var detail = String(errors || "").trim().replace(/\s+/g, " ").slice(0, 300)
    return prefix + (detail ? ": " + detail : " (exit " + exitCode + ")")
  }

  // An open or explicit reload during a saved-item job reads after the chain
  // finishes (an image publication may immediately submit a guarded write).
  function resumePinsRead() {
    if (root.pinsReadPending && !root.pinsBusy && !root.pinsReadInFlight && !root.pinsReadCompleting)
      root.startPinsRead()
  }

  // AFTERREAD, if given, belongs to this request's read, including a deferred read.
  function startPinsRead(afterRead, keepListPickerGeneration, recovery) {
    if (keepListPickerGeneration === undefined) root.pendingListOrder = null
    if (root.pinsBusy || root.pinsReadInFlight || root.pinsReadCompleting) {
      root.pinsReadPending = true
      if (afterRead) root.pendingPinsReadCallbacks = root.pendingPinsReadCallbacks.concat([afterRead])
      return
    }
    root.pinsReadPickerGeneration = keepListPickerGeneration === undefined ? -1 : keepListPickerGeneration
    if (!recovery) {
      root.pinsReadPending = false
      root.pinsReadCallbacks = root.pendingPinsReadCallbacks
      root.pendingPinsReadCallbacks = []
    }
    if (afterRead) root.pinsReadCallbacks = root.pinsReadCallbacks.concat([afterRead])
    root.pinsReadInFlight = true
    root.pinsReadSync = root.openingSync
    root.pinsReadFull = !recovery
    root.pendingStoreReadError = ""
    root.readPinsFile("read-pins", function(result) {
      if (!recovery && result.status === "ok" && result.hasOld) root.migrateOldStore(result)
      else if (!recovery && result.status === "ok" && result.cleanupOld && result.fingerprint !== "absent")
        root.retireOldStore("absent", result)
      else {
        if (!recovery && result.status === "ok" && result.backupExists)
          root.pendingStoreReadError = "A migrated backup already exists; the old file was left in place"
        if (result.status !== "ok") root.completePinsRead(result)
        else if (recovery) root.restoreStoreImages(result)
        else root.mergeConflictCopies(result)
      }
    })
  }

  // One bounded collector for both stores and the post-migration readback.
  // pinsReadInFlight covers the entire sequence, including image publication.
  function readPinsFile(operation, callback, name) {
    root.pinsFileReadCallback = callback
    root.pinsReadTimedOut = false
    pinsReadProcess.command = ["/usr/bin/env", "bash", root.filesHelper(), operation].concat(name ? [name] : [])
    pinsReadProcess.running = true
    pinsReadWatchdog.restart()
  }

  function finishPinsRead(exitCode) {
    var callback = root.pinsFileReadCallback
    if (!callback) return
    root.pinsFileReadCallback = null
    pinsReadWatchdog.stop()
    var result = { status: "unreadable", store: ClipboardHistory.emptyStore() }
    if (!root.pinsReadTimedOut && (exitCode === 0 || exitCode === 3)) {
      var output = pinsReadOutput.text
      var header = /^(absent|[0-9]+:[0-9]+:[0-9]+:-?[0-9]+) ([0123])((?: [^ \n]{1,80}){0,20})\n/.exec(output)
      var conflicts = header && header[3] ? header[3].slice(1).split(" ") : []
      if (header && conflicts.every(ClipboardHistory.isConflictName)) {
        var bytes = pinsReadOutput.data.byteLength - header[0].length
        if (exitCode === 3 && header[1] === "absent" && bytes === 0) result.status = "ok"
        else if (exitCode === 0 && header[1] !== "absent") {
          if (bytes > ClipboardHistory.maxPinsFileBytes) result.status = "oversized"
          else result = ClipboardHistory.parseStore(output.slice(header[0].length).replace(/^\uFEFF/, ""))
        }
        result.conflicts = conflicts
        result.fingerprint = header[1]
        result.hasOld = header[2] === "1"
        result.cleanupOld = header[2] === "2"
        result.backupExists = header[2] === "3"
      }
    }
    // Let this Process finish its exit notification before reusing the collector.
    Qt.callLater(function() { callback(result) })
  }

  // BASE is the validated main store, so conflict copies still merge into it.
  function migrationProblem(base, detail) {
    root.pendingStoreReadError = "Old saved items could not be moved (" + detail + "); they were left in place"
    root.mergeConflictCopies(base)
  }

  function migrateOldStore(base) {
    root.readPinsFile("read-old-pins", function(old) {
      if (old.status !== "ok") {
        root.migrationProblem(base, "file is " + old.status)
        return
      }
      if (old.fingerprint === "absent") {
        root.mergeConflictCopies(base)
        return
      }
      root.mergeOldStore(base, old.store, old.fingerprint)
    })
  }

  function mergeOldStore(base, oldStore, oldFingerprint) {
    // A manually relocated v1/v2 store can still reference old private copies.
    // Move those too before retiring that directory.
    var movedBase = ClipboardHistory.rerootImagePaths(base.store, root.oldPinsImageDirectory, root.pinsImageDirectory)
    var moved = ClipboardHistory.rerootImagePaths(oldStore, root.oldPinsImageDirectory, root.pinsImageDirectory)
    var merge = ClipboardHistory.mergeStores(movedBase, moved)
    if (merge.status !== "ok" && merge.status !== "noop") {
      root.migrationProblem(base, root.mergeLimit(merge.status))
      return
    }
    var names = ClipboardHistory.storeImageNames(merge.store, root.pinsImageDirectory)
    var needsWrite = merge.status === "ok" || movedBase !== base.store || base.fingerprint === "absent"
    function copyNext(index) {
      if (index === names.length) {
        root.commitMigration(base, merge.store, needsWrite, oldFingerprint)
        return
      }
      root.runWorkerJob("migrate-image", [names[index]], "", function(code, output, errors) {
        if (code !== 0 || output !== "ok\n")
          root.migrationProblem(base, root.jobError("image copy failed", code, errors))
        else copyNext(index + 1)
      }, root.pinImageTimeout)
    }
    copyNext(0)
  }

  function commitMigration(base, mergedStore, needsWrite, oldFingerprint) {
    function verify(expected, failure) {
      root.readPinsFile("read-pins", function(current) {
        if (current.status !== "ok" || failure || current.fingerprint !== expected) {
          if (current.status === "ok") root.recordReadError(failure || root.savedItemsChanged, true)
          if (current.status === "ok") root.restoreStoreImages(current)
          else root.completePinsRead(current)
          return
        }
        root.retireOldStore(oldFingerprint, current)
      })
    }
    if (!needsWrite) {
      verify(base.fingerprint, "")
      return
    }
    var serialized = ClipboardHistory.serializeStore(mergedStore)
    if (serialized.status !== "ok") {
      root.migrationProblem(base, "saved item size limit")
      return
    }
    root.writeStoreFile(base.fingerprint, serialized.text, function(token, failure) { verify(token, failure) })
  }

  function retireOldStore(oldFingerprint, current) {
    root.runWorkerJob("retire-old-store", [oldFingerprint, current.fingerprint], "", function(code, output, errors) {
      if (code === 4) {
        root.readPinsFile("read-pins", function(result) {
          if (result.status === "ok") root.recordReadError(root.savedItemsChanged, true)
          if (result.status === "ok") root.restoreStoreImages(result)
          else root.completePinsRead(result)
        })
        return
      }
      if (code !== 0 || output !== "ok\n")
        root.pendingStoreReadError = root.jobError("Could not retire old saved items", code, errors)
      root.mergeConflictCopies(current)
    }, root.pinImageTimeout)
  }

  function mergeLimit(status) {
    var limits = { "pins-full": "pin limit", "items-full": "saved item limit", "lists-full": "list count limit",
      "list-full": "items per list limit", "file-size-limit": "4 MiB file limit",
      "aggregate-text-limit": "aggregate text limit" }
    return limits[status] || "invalid merged store"
  }

  function recordReadError(message, first) {
    var previous = root.pendingStoreReadError
    root.pendingStoreReadError = !previous ? message
      : (first ? message + " · " + previous : previous + " · " + message)
  }

  function mergeConflictCopies(base) {
    var names = base.conflicts.filter(function(name) {
      if (root.pinsReadSync.merged.indexOf(name) >= 0) return false
      if (root.pinsReadSync.conflicts.indexOf(name) >= 0) return true
      if (root.pinsReadSync.conflicts.length >= 20) return false
      root.pinsReadSync.conflicts.push(name)
      return true
    })
    var store = base.store
    var merged = []
    function readNext(index) {
      if (index === names.length) {
        if (merged.length) root.commitConflictMerge(base, store, merged)
        else root.restoreStoreImages(base)
        return
      }
      var name = names[index]
      root.readPinsFile("read-conflict", function(copy) {
        if (copy.fingerprint === "absent") {
          readNext(index + 1)
          return
        }
        if (copy.status !== "ok") root.recordReadError(name + " is " + copy.status)
        else {
          var merge = ClipboardHistory.mergeStores(store, copy.store)
          if (merge.status !== "ok" && merge.status !== "noop") {
            root.recordReadError("Could not merge saved items (" + root.mergeLimit(merge.status) + ")", true)
            root.restoreStoreImages(base)
            return
          }
          if (merge.status === "ok") store = merge.store
          merged.push({ name: name, fingerprint: copy.fingerprint })
        }
        readNext(index + 1)
      }, name)
    }
    readNext(0)
  }

  function commitConflictMerge(base, store, merged) {
    function verify(expected, failure) {
      root.readPinsFile("read-pins", function(current) {
        if (current.status !== "ok" || current.fingerprint !== expected || failure) {
          if (current.status === "ok") root.recordReadError(failure || root.savedItemsChanged, true)
          if (current.status === "ok") root.restoreStoreImages(current)
          else root.completePinsRead(current)
          return
        }
        current.conflictsMerged = true
        function removeNext(index) {
          if (index === merged.length) {
            root.restoreStoreImages(current)
            return
          }
          var copy = merged[index]
          root.runWorkerJob("remove-conflict", [copy.name, copy.fingerprint, current.fingerprint], "", function(code, output, errors) {
            if (code === 5) {
              verify(current.fingerprint, root.savedItemsChanged)
              return
            }
            root.pinsReadSync.merged.push(copy.name)
            if (code !== 0 || output !== "ok\n")
              root.recordReadError(root.jobError("Could not remove " + copy.name, code, errors))
            removeNext(index + 1)
          }, root.pinsJobTimeout)
        }
        removeNext(0)
      })
    }
    if (store === base.store) verify(base.fingerprint, "")
    else {
      var serialized = ClipboardHistory.serializeStore(store)
      if (serialized.status === "ok") root.writeStoreFile(base.fingerprint, serialized.text, verify)
      else {
        root.recordReadError("Could not merge saved items (4 MiB file limit)", true)
        root.restoreStoreImages(base)
      }
    }
  }

  function restoreStoreImages(result) {
    var names = ClipboardHistory.storeImageNames(result.store, root.pinsImageDirectory)
    var prune = root.pinsReadFull && !root.pinsReadSync.pruned
    if (!prune && !names.length) {
      root.missingImageUrls = {}
      root.completePinsRead(result)
      return
    }
    if (prune) root.pinsReadSync.pruned = true
    // The worker prunes nothing while a conflict copy remains, and stops with status 4
    // if the store is no longer the one read here. Then read it and restore without pruning.
    var operands = prune ? ["--prune", result.fingerprint] : []
    root.runWorkerJob("restore-images", operands, names.join("\n") + "\n", function(code, output, errors) {
      if (prune && code === 4) {
        root.readPinsFile("read-pins", function(current) {
          if (current.status === "ok") {
            if (result.conflictsMerged) current.conflictsMerged = true
            root.restoreStoreImages(current)
          } else root.completePinsRead(current)
        })
        return
      }
      if (code !== 0 || !output.endsWith("ok\n")) {
        root.recordReadError(root.jobError("Could not restore saved images", code, errors))
        // Nothing was confirmed; a later image action still checks its own file.
        root.missingImageUrls = {}
      } else {
        var missing = {}
        output.trim().split("\n").slice(0, -1).forEach(function(name) {
          var unavailable = name.charAt(0) === "!"
          if (unavailable) name = name.slice(1)
          missing[String(Util.fileUrl(root.pinsImageDirectory + "/" + name))] = unavailable ? "unavailable" : "missing"
        })
        root.missingImageUrls = missing
      }
      root.completePinsRead(result)
    }, root.pinImageTimeout)
  }

  function completePinsRead(result) {
    if (result.status !== "ok") root.missingImageUrls = {}
    root.pinsFingerprint = result.status === "ok" ? result.fingerprint : ""
    root.pinsStatus = result.status
    root.pinsError = result.status === "ok" ? "" : root.pinsStatusMessage(result.status)
    if (result.status === "ok") root.clearPinActionError(true)
    if (root.pinsReadFull) {
      if (root.storeReadError && root.pinActionError === root.storeReadError) root.clearPinActionError()
      root.storeReadError = result.status === "ok" ? root.pendingStoreReadError : ""
      root.pendingStoreReadError = ""
      if (root.storeReadError) root.reportPinError(root.storeReadError)
    }
    // A recovery read keeps the list card, or the confirmation that returns to one,
    // even when the user has since moved between them (Escape back to All lists).
    var keepGeneration = root.pinsReadPickerGeneration
    if (keepGeneration >= 0
        && (root.listPickerOpen ? root.listPickerMode !== "save" : !!root.listPickerReturn))
      keepGeneration = root.listPickerGeneration
    root.setStore(result.store, keepGeneration)
    if (result.conflictsMerged) root.pendingMergeNotice = true
    root.pinsReadCompleting = true
    root.pinsReadInFlight = false
    var callbacks = root.pinsReadCallbacks
    root.pinsReadCallbacks = []
    try {
      for (var i = 0; i < callbacks.length; i++) callbacks[i](result.status === "ok")
    } finally {
      root.pinsReadCompleting = false
      root.resumePinsRead()
    }
  }

  // Rebuild only after the assignment has completed, so every binding derived from
  // the store (pins, prepared rows, hidden keys) is current.
  function setStore(next, keepListPickerGeneration, followSelection, fromOrderWrite) {
    var overviewIndex = root.listPickerSelectedIndex
    var overviewRow = root.listPickerOpen && root.listPickerMode === "lists"
      && root.listPickerGeneration === keepListPickerGeneration ? root.listPickerDisplayRows[overviewIndex] : null
    if (!fromOrderWrite) root.pendingListOrder = null
    var previousStore = root.store
    var listVanished = root.activeListId !== "" && !ClipboardHistory.findList(next, root.activeListId)
    var source = followSelection && root.opened && !listVanished ? root.selectedSource() : null
    if (source && root.listPickerOpen && root.listPickerMode === "save"
        && keepListPickerGeneration === root.listPickerGeneration)
      source.allowHistoryCopy = true
    if (listVanished) {
      root.activeListId = ""
      root.selectedIndex = 0
      root.cursorActive = true
      if (root.previewExpanded) root.closeExpandedPreview()
    }
    root.store = next
    if (overviewRow && overviewRow.kind === "list") {
      root.highlightOverviewList(overviewRow.listId, overviewIndex)
      Qt.callLater(root.positionListPickerAtSelected)
    }
    root.invalidateEntryActions(keepListPickerGeneration)
    // A rename ends once its row leaves the current view, even if the item is kept elsewhere.
    if (root.renaming) {
      var view = root.activeList ? root.activeList.items : next.pinned
      var visibleItem = view.indexOf(root.renameItemId) >= 0
      if (root.clipboardSearchActive) {
        var sections = root.clipboardSections()
        visibleItem = sections.pinned.concat(sections.lists).some(function(row) {
          return row.itemId === root.renameItemId
        })
      }
      if (listVanished || !visibleItem) {
        root.displayRebuildDeferred = false
        root.cancelRename(true)
      }
    }
    if (root.clearConfirmOpen && root.confirmKind === "list-remove") {
      var list = ClipboardHistory.findList(next, root.confirmListId)
      if (!list || list.items.indexOf(root.confirmItemId) < 0) root.cancelClearHistory()
    } else if (root.clearConfirmOpen && root.confirmKind === "list-delete") {
      if (!ClipboardHistory.findList(next, root.confirmListId)) root.cancelClearHistory()
    } else if (root.clearConfirmOpen && root.confirmKind === "unpin" && next.pinned.indexOf(root.confirmItemId) < 0) {
      root.cancelClearHistory()
    }
    if (root.opened) root.rebuildDisplay(source)
    if (root.listPickerOpen) {
      if (root.listPickerMode === "rename" && !ClipboardHistory.findList(next, root.listPickerListId))
        root.closeListPicker()
      else if (root.listPickerMode === "save" && root.listPickerStored
          && !ClipboardHistory.findSavedItemById(next, root.listPickerItemId)) {
        var historyRow
        if (!root.activeListId && !listVanished && keepListPickerGeneration === root.listPickerGeneration) {
          var previousItem = ClipboardHistory.findSavedItemById(previousStore, root.listPickerItemId)
          var keys = ClipboardHistory.pinMatchKeys(previousItem)
          var copies = root.preparedHistory.filter(function(row) { return ClipboardHistory.keysIntersect(row.matchKeys, keys) })
          var selected = root.selectedRow()
          // A query can match only one of several equivalent history copies.
          historyRow = selected && copies.find(function(row) { return row.index === selected.historyIndex })
          if (!historyRow) historyRow = copies[0]
        }
        if (historyRow) root.bindListPickerToHistory(historyRow, historyRow.index)
        else root.closeListPicker()
      }
    }
  }

  // A corrupt, oversized, or unreadable pins file is never overwritten: every pin
  // change is refused until the file is fixed and read again.
  function pinsActionBlocked(allowOrderWrite) {
    var message = ""
    if (root.pinsReadInFlight || root.pinsStatus === "loading") message = "Pinned entries are still loading"
    else if (root.pinsStatus !== "ok") message = root.pinsError || root.pinsStatusMessage(root.pinsStatus)
    else if (root.pinsBusy && !(allowOrderWrite && root.listOrderWriting && root.pendingListOrder))
      message = "Pinned entries are still being updated"
    if (message) root.reportPinError(message, true)
    return message !== ""
  }

  // A positive timeout kills a job that has not finished in time and reports it as
  // timed out; the callback still runs exactly once.
  function runWorkerJob(operation, operands, input, callback, timeout) {
    var groupJob = operation === "write-pins" || operation === "pin-image" || operation === "unpin-image"
      || operation === "migrate-image" || operation === "retire-old-store" || operation === "restore-images" || operation === "remove-conflict"
    var token = groupJob ? root.jobToken() : ""
    var properties = {
      phase: operation,
      callback: callback,
      input: input || "",
      timeout: timeout || 0,
      groupJob: groupJob,
      token: token,
      command: ["/usr/bin/env", "bash", root.filesHelper(), operation].concat(operands)
    }
    if (groupJob) properties.environment = { CLIPBOARD_PLUS_JOB_TOKEN: token }
    var job = externalProcessComponent.createObject(root, properties)
    if (!job) {
      callback(-1, "", "Could not start the clipboard worker")
      return
    }
    job.requested = true
    job.running = true
  }

  // Identifies one pins job to stop-group. Not a secret: it only has to be unique,
  // so a process group number reused after the job ended is never mistaken for it.
  function jobToken() {
    var token = ""
    while (token.length < 32)
      token += ("00000000" + Math.floor(Math.random() * 0x100000000).toString(16)).slice(-8)
    return token.slice(0, 32)
  }

  function writeStoreFile(expected, text, callback, errorPrefix) {
    root.runWorkerJob("write-pins", [expected], text, function(code, output, errors) {
      var match = /^([0-9]+:[0-9]+:[0-9]+:-?[0-9]+)\nok\n$/.exec(output)
      if (code === 0 && match) callback(match[1], "")
      else if (code === 4) callback("", "", true)
      else callback("", root.jobError(errorPrefix || "Could not save pinned entries", code, errors))
    }, root.pinsJobTimeout)
  }

  function writePins(nextStore, onSuccess, onFailure, options) {
    if (root.pinsActionBlocked()) {
      if (onFailure) onFailure()
      return
    }
    var opts = options || {}
    // A write that follows an image copy belongs to the opening that started the copy.
    var generation = root.publishedImageGeneration >= 0 ? root.publishedImageGeneration : root.openGeneration
    var serialized = ClipboardHistory.serializeStore(nextStore)
    if (serialized.status !== "ok") {
      if (opts.listOrder) root.pendingListOrder = null
      root.reportPinError(opts.listOperation
        ? ClipboardHistory.listErrorMessage(serialized.status, opts.listName)
        : (serialized.status === "oversized"
          ? "Pinned entries would exceed their size limit"
          : "Could not save pinned entries"))
      if (onFailure) onFailure()
      return
    }
    root.pinsBusy = true
    root.listOrderWriting = opts.listOrder === true
    root.writeStoreFile(root.pinsFingerprint, serialized.text, function(token, failure, changed) {
      root.pinsBusy = false
      root.listOrderWriting = false
      var keepGeneration = opts.keepListPickerGeneration
      if (opts.listOrder && root.pendingListOrder && (root.listPickerMode === "lists" || root.listPickerReturn))
        keepGeneration = root.listPickerGeneration
      if (!token) {
        if (failure) root.reportPinError(failure)
        else if (root.pinActionError === root.savedItemsChanged) root.clearPinActionError()
        // The file may or may not have been replaced (a failure or timeout can come
        // after the rename). Read back what is on disk first; failure cleanup runs
        // only against that state, and not at all if it cannot be read.
        root.startPinsRead(function(readOk) {
          if (!readOk) root.reportPinError(root.pinsError, true)
          else {
            if (changed) root.reportPinError(root.savedItemsChanged)
            if (onFailure) onFailure()
          }
        }, root.listPickerMode === "lists" || root.listPickerReturn ? keepGeneration : undefined, true)
        return
      }
      root.pinsFingerprint = token
      root.clearPinActionError()
      // A read requested during a move discarded the queue. Read the committed order now.
      if (opts.listOrder && !root.pendingListOrder) {
        root.startPinsRead()
        return
      }
      var previousStore = root.store
      var hadOpenCard = root.actionsOpen || root.listPickerOpen
      root.setStore(serialized.store, keepGeneration, generation === root.openGeneration, opts.listOrder)
      if (onSuccess) onSuccess(hadOpenCard)
      var released = ClipboardHistory.releasedImagePaths(previousStore, serialized.store)
      for (var i = 0; i < released.length; i++) root.releasePinnedImage(released[i])
    }, opts.listOperation ? "Could not update lists" : "Could not save pinned entries")
  }

  function validPinnedImagePath(path) {
    return !!ClipboardHistory.privateImageName(path, root.pinsImageDirectory)
  }

  function reportPinError(message, stateError) {
    root.historyError = message
    root.pinActionError = message
    root.pinActionErrorIsState = stateError === true
    root.pinActionErrorShown = root.opened
  }

  function clearPinActionError(stateOnly) {
    if (stateOnly && !root.pinActionErrorIsState) return
    if (root.pinActionError && root.historyError === root.pinActionError) root.historyError = ""
    root.pinActionError = ""
    root.pinActionErrorIsState = false
    root.pinActionErrorShown = false
  }

  // Remove a private pinned-image copy that no saved item references any more, judged
  // only against a store confirmed from disk: an unreadable or unread file may still
  // reference the same content-named copy.
  function releasePinnedImage(path) {
    if (!path) return
    var fingerprint = root.pinsFingerprint
    if (!root.pendingImageReleases.some(function(job) { return job.path === path && job.fingerprint === fingerprint }))
      root.pendingImageReleases = root.pendingImageReleases.concat([{path: path, fingerprint: fingerprint}])
    root.drainImageReleases()
  }

  function drainImageReleases() {
    if (root.pinsBusy) return
    if (root.pinsStatus !== "ok" || root.pinsReadInFlight) {
      root.pendingImageReleases = []
      return
    }
    while (root.pendingImageReleases.length > 0) {
      var release = root.pendingImageReleases[0]
      var path = release.path
      root.pendingImageReleases = root.pendingImageReleases.slice(1)
      if (release.fingerprint !== root.pinsFingerprint || !root.validPinnedImagePath(path)
          || ClipboardHistory.storeImageReferenced(root.store, path))
        continue
      root.pinsBusy = true
      root.runWorkerJob("unpin-image", [path, release.fingerprint], "", function(exitCode, output, errors) {
        root.pinsBusy = false
        if (exitCode !== 4 && (exitCode !== 0 || output !== "ok\n"))
          root.reportPinError(root.jobError("Could not remove the pinned image copy", exitCode, errors))
        root.drainImageReleases()
      }, root.pinsJobTimeout)
      return
    }
  }

  function togglePinAt(index, rename) {
    if (index < 0 || index >= displayModel.count) return
    root.cursorActive = true
    root.selectedIndex = index
    var row = displayModel.get(index)
    var renameRequest = rename ? { opening: root.openGeneration, expanded: root.previewExpanded } : null
    if (row.pinned && !rename) {
      root.unpinStoredItem(row.itemId, false)
      return
    }
    if (row.stored) {
      if (row.pinned) {
        if (rename) root.startRename()
        return
      }
      if (root.pinsActionBlocked()) return
      var pinned = ClipboardHistory.pinItem(root.store, row.itemId)
      if (pinned.status !== "ok") {
        root.reportPinError(root.pinAddErrorMessage(pinned.status))
        return
      }
      root.writePinnedStore(pinned.store, "", renameRequest)
      return
    }
    root.pinRow(row, renameRequest)
  }

  function pinAddErrorMessage(status) {
    if (status === "full") return "Pin limit reached (" + ClipboardHistory.maxPins + "); unpin an entry first"
    if (status === "items-full")
      return "Saved item limit reached (" + ClipboardHistory.maxSavedItems + "); remove a saved item first"
    if (status === "duplicate") return "This entry is already pinned"
    if (status === "oversized") return "Pinned entries would exceed their size limit"
    return "Could not pin this entry"
  }

  // Saved images get a private, content-named copy so stock image cleanup cannot break them.
  function publishSavedImage(entry, suffix, invalidMessage, copyErrorPrefix, onPublished) {
    var imageSource = entry.path
    if (!root.validActionPath(imageSource) || !suffix) {
      root.reportPinError(invalidMessage)
      return false
    }
    root.pinsBusy = true
    var generation = root.openGeneration
    root.runWorkerJob("pin-image", [imageSource, suffix], "", function(exitCode, output, errors) {
      root.pinsBusy = false
      var report = /^(created|reused)\n([^\r\n]+)\nok\n$/.exec(output)
      if (exitCode !== 0 || !report || !root.validPinnedImagePath(report[2])) {
        root.reportPinError(root.jobError(copyErrorPrefix, exitCode, errors))
        return
      }
      // The copy is published before the pins file refers to it. The callback's
      // write starts synchronously, so it sees the opening that began the copy.
      root.setImageFileStatus(report[2], "")
      root.publishedImageGeneration = generation
      try {
        onPublished({ type: "image", path: report[2], mime: entry.mime, capturedAt: entry.capturedAt },
          imageSource, report[1] === "created" ? report[2] : "")
      } finally {
        root.publishedImageGeneration = -1
      }
    }, root.pinImageTimeout)
    return true
  }

  function writePinnedStore(nextStore, copy, renameRequest) {
    var itemId = nextStore.pinned.length > 0 ? nextStore.pinned[0] : ""
    root.writePins(nextStore, function(hadOpenCard) {
      var row = root.selectedRow()
      // Rename only the visible new pin, and only when nothing else has taken over.
      if (renameRequest && root.opened && root.openGeneration === renameRequest.opening
          && row && row.stored && row.itemId === itemId && root.previewExpanded === renameRequest.expanded
          && !hadOpenCard && !root.clearConfirmOpen && !root.editorOpen && !root.externalBusy && !root.renaming)
        root.startRename()
    }, copy ? function() {
      root.releasePinnedImage(copy)
    } : null)
  }

  function pinRow(row, renameRequest) {
    if (row.pinned) {
      if (renameRequest) root.startRename()
      return
    }
    if (row.entryType === "oversized") {
      root.reportPinError("Oversized text cannot be pinned; its contents are not retained")
      return
    }
    if (root.pinsActionBlocked()) return
    if (root.pins.length >= ClipboardHistory.maxPins) {
      root.reportPinError("Pin limit reached (" + ClipboardHistory.maxPins + "); unpin an entry first")
      return
    }
    var entry = ClipboardHistory.normalizeEntry(root.history[row.historyIndex])
    if (!entry || entry.oversized) {
      root.reportPinError("Could not pin this entry")
      return
    }
    var savedId = ClipboardHistory.findSavedItem(root.store, entry)
    if (savedId) {
      var pinned = ClipboardHistory.pinItem(root.store, savedId)
      if (pinned.status !== "ok") {
        root.reportPinError(root.pinAddErrorMessage(pinned.status))
        return
      }
      root.writePinnedStore(pinned.store, "", renameRequest)
      return
    }
    if (root.store.items.length >= ClipboardHistory.maxSavedItems) {
      root.reportPinError(root.pinAddErrorMessage("items-full"))
      return
    }
    if (entry.type !== "image") {
      root.addPinnedEntry(entry, "", "", renameRequest)
      return
    }
    root.publishSavedImage(
      entry,
      root.imageSuffix(row),
      "Pinning an image requires a valid local image path",
      "Could not copy the image for pinning",
      function(copiedEntry, imageSource, copy) {
        root.addPinnedEntry(copiedEntry, imageSource, copy, renameRequest)
      }
    )
  }

  function addPinnedEntry(entry, sourcePath, copy, renameRequest) {
    var added = ClipboardHistory.pinEntry(root.store, entry, {
      savedAt: new Date().toISOString(),
      sourcePath: sourcePath || undefined
    })
    if (added.status !== "ok") {
      root.reportPinError(root.pinAddErrorMessage(added.status))
      root.releasePinnedImage(copy)
      return
    }
    root.writePinnedStore(added.store, copy, renameRequest)
  }

  function unpinStoredItem(itemId, removeHistory) {
    if (root.pinsActionBlocked()) return
    var item = root.storedItem(itemId)
    if (!item || root.store.pinned.indexOf(itemId) < 0) return
    var unpinned = ClipboardHistory.unpinItem(root.store, itemId)
    if (unpinned.status !== "ok") {
      root.reportPinError("Could not save pinned entries")
      return
    }
    root.writePins(unpinned.store, function() {
      if (removeHistory) root.removeHistoryCopies(item)
    }, null)
  }

  // Unpinning never depends on stock history: the history copy is removed only when
  // it is loaded and history writes are currently allowed.
  function removeHistoryCopies(pin) {
    if (root.historyStatus !== "ok" || root.historyContainsOversized || root.historyWritePending
        || root.historyReadPending || root.historyReadInFlight) return
    var next = ClipboardHistory.removePinnedFromHistory(root.history, pin)
    if (next.length === root.history.length) return
    var source = root.selectedSource()
    var previousHistory = root.history
    var retainedIndex = source && source.historyIndex !== undefined
      ? next.indexOf(previousHistory[source.historyIndex]) : -1
    root.history = next
    if (!root.saveHistory()) {
      root.history = previousHistory
      return
    }
    root.disarmPointer()
    root.rebuildAfterHistoryWrite(source, retainedIndex)
  }

  function requestDeletePinned(row) {
    if (root.pinsActionBlocked()) return
    var item = root.storedItem(row && row.itemId)
    if (!item || root.store.pinned.indexOf(item.id) < 0) return
    root.cancelRename(false)
    root.closeActions(false)
    root.closeListPicker(false)
    root.confirmKind = "unpin"
    root.confirmItemId = item.id
    root.confirmListId = ""
    root.confirmListName = ""
    clearConfirm.selectedIndex = 0
    root.clearConfirmOpen = true
  }

  function requestRemoveFromList(row) {
    var list = root.activeList
    if (!list || !row || !row.stored) return
    if (root.pinsActionBlocked()) return
    if (!root.storedItem(row.itemId)) return
    root.cancelRename(false)
    root.closeActions(false)
    root.closeListPicker(false)
    root.confirmKind = "list-remove"
    root.confirmItemId = row.itemId
    root.confirmListId = list.id
    root.confirmListName = list.name
    clearConfirm.selectedIndex = 0
    root.clearConfirmOpen = true
  }

  function requestDeleteList(listId) {
    var list = ClipboardHistory.findList(root.store, listId || root.activeListId)
    if (!list) return
    if (root.pinsActionBlocked(root.listPickerMode === "lists")) return
    root.cancelRename(false)
    root.closeActions(false)
    root.closeListPicker(false)
    if (root.previewExpanded) root.previewExpanded = false
    root.confirmKind = "list-delete"
    root.confirmItemId = ""
    root.confirmListId = list.id
    root.confirmListName = list.name
    clearConfirm.selectedIndex = 0
    root.clearConfirmOpen = true
  }

  function confirmDeleteList(listId, listName) {
    var list = ClipboardHistory.findList(root.store, listId)
    if (!list) return
    if (root.pinsActionBlocked()) return
    var deleted = ClipboardHistory.deleteList(root.store, listId)
    if (deleted.status !== "ok") {
      root.reportPinError(ClipboardHistory.listErrorMessage(deleted.status, list.name || listName))
      return
    }
    root.writePins(deleted.store, null, null, { listOperation: true, listName: list.name || listName,
      keepListPickerGeneration: root.listPickerOpen ? root.listPickerGeneration : undefined })
  }

  function removeListItem(listId, itemId) {
    var list = ClipboardHistory.findList(root.store, listId)
    if (!list || list.items.indexOf(itemId) < 0) return
    if (root.pinsActionBlocked()) return
    var removed = ClipboardHistory.removeFromList(root.store, listId, itemId)
    if (removed.status !== "ok") {
      root.reportPinError("Could not save pinned entries")
      return
    }
    root.writePins(removed.store, function() {
      if (displayModel.count === 0) root.cursorActive = false
    }, null)
  }

  function startRename() {
    var row = root.selectedRow()
    if (!row) return
    if (!row.stored) {
      root.reportPinError("Only saved entries can be renamed; Ctrl+P pins it or Ctrl+L saves it to a list")
      return
    }
    if (root.pinsActionBlocked()) return
    var item = root.storedItem(row.itemId)
    if (!item) return
    root.closeActions(false)
    root.closeListPicker(false)
    if (root.previewExpanded) root.previewExpanded = false
    root.historyError = ""
    root.renameDefault = ClipboardHistory.normalizePinName(row.previewText)
    root.renameInitial = item.name ? item.name : root.renameDefault
    root.renameText = root.renameInitial
    root.renameSelectAll = true
    root.renameItemId = item.id
    resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
  }

  function cancelRename(refocus) {
    if (!root.renaming) return
    root.renameItemId = ""
    root.renameText = ""
    root.renameInitial = ""
    root.renameDefault = ""
    root.renameSelectAll = false
    if (root.displayRebuildDeferred && root.opened) root.rebuildDisplay(root.deferredSelectionSource)
    if (refocus !== false && root.opened && !root.actionsOpen && !root.listPickerOpen && !root.externalBusy)
      keyCatcher.forceActiveFocus()
  }

  // Renaming never changes the payload; an empty name restores the default title.
  function commitRename(text) {
    if (!root.renaming) return
    var itemId = root.renameItemId
    var initial = root.renameInitial
    var defaultTitle = root.renameDefault
    root.cancelRename(true)
    var item = root.storedItem(itemId)
    if (!item) return
    var name = ClipboardHistory.normalizePinName(text)
    if (name === initial) return
    // Text equal to the default title stores no custom name.
    if (name === defaultTitle) name = ""
    if (name === String(item.name || "")) return
    var renamed = ClipboardHistory.renameItem(root.store, item.id, name)
    if (renamed.status === "ok") root.writePins(renamed.store, null, null)
  }

  Component.onCompleted: {
    root.scheduleHistoryReload()
    root.startPinsRead()
  }

  ListModel { id: displayModel }

  PointerMoveGate {
    id: pointerGate
    referenceItem: card
  }

  FileView {
    id: historyFile
    path: root.historyPath
    watchChanges: true
    preload: false
    atomicWrites: true
    printErrors: false
    onFileChanged: root.scheduleHistoryReload()
    onSaved: {
      if (root.historyWritePending) root.historyWriteReportedSaved = true
      root.scheduleHistoryReload()
    }
    onSaveFailed: {
      if (root.historyWritePending) root.historyWriteFailed = true
      root.scheduleHistoryReload()
    }
  }

  Process {
    id: historyReadProcess
    command: []
    stdout: StdioCollector {
      id: historyReadOutput
      waitForEnd: true
    }
    onExited: function(exitCode, exitStatus) { root.finishHistoryRead(exitCode) }
  }

  Component {
    id: externalProcessComponent
    Process {
      id: job
      property var request
      property string phase
      property var callback: null
      property string input: ""
      property int timeout: 0
      property bool timedOut: false
      property bool requested: false
      property bool finished: false
      // Pins jobs lead their own process group (ClipboardFiles.sh); a timed-out one
      // is stopped as a group and completes only once the whole group is gone.
      property bool groupJob: false
      property bool stopping: false
      // A pins job's random token, in its environment; stop-group signals the group
      // only while a member carries it, so a reused group number is never touched.
      property string token: ""
      readonly property int outputLimit: phase === "restore-images" ? 71003 : 4096
      property string output: ""
      property string errors: ""

      stdout: SplitParser {
        onRead: function(data) {
          if (job.output.length < job.outputLimit) job.output += (data + "\n").slice(0, job.outputLimit - job.output.length)
        }
      }
      stderr: SplitParser {
        onRead: function(data) {
          if (job.errors.length < 4096) job.errors += (data + "\n").slice(0, 4096 - job.errors.length)
        }
      }
      property var watchdog: null
      stdinEnabled: job.input.length > 0
      onStarted: {
        job.armWatchdog()
        if (job.input.length > 0) {
          job.write(job.input)
          // Closing stdin delivers end of file after the buffered data.
          job.stdinEnabled = false
        }
      }
      // Armed when the job is requested, so a process that never reports starting
      // is still timed out.
      function armWatchdog() {
        if (job.timeout <= 0 || job.watchdog || job.finished) return
        job.watchdog = Qt.createQmlObject("import QtQuick; Timer { repeat: false }", job)
        job.watchdog.interval = job.timeout
        job.watchdog.triggered.connect(job.expire)
        job.watchdog.start()
      }
      onRequestedChanged: if (job.requested) job.armWatchdog()
      function expire() {
        if (job.finished) return
        job.timedOut = true
        var group = Number(job.processId)
        if (job.groupJob && job.running && group > 1 && job.token) {
          job.stopping = true
          root.runWorkerJob("stop-group", [String(group), job.token], "", function() {
            job.stopping = false
            // stop-group returns once the group is gone, or fails or times out. The
            // job reports a timeout either way, without waiting for an exit event a
            // worker stuck in uninterruptible sleep would never deliver.
            if (job.running) job.signal(9)
            Qt.callLater(function() {
              if (job && !job.finished) job.complete(-1)
            })
          }, 10000)
          return
        }
        if (job.running) job.signal(9)
        Qt.callLater(function() {
          if (job && !job.finished) job.complete(-1)
        })
      }
      function complete(exitCode) {
        if (job.finished) return
        job.finished = true
        if (job.watchdog) job.watchdog.stop()
        if (root.externalJob === job) root.externalJob = null
        if (job.timedOut) job.errors = "Timed out after " + Math.round(job.timeout / 1000) + " seconds"
        if (job.callback) job.callback(job.timedOut ? -1 : exitCode, job.output, job.errors)
        else root.externalProcessFinished(job.request, job.phase, exitCode, job.output, job.errors)
        job.destroy()
      }
      onExited: function(exitCode, exitStatus) { if (!job.stopping) job.complete(exitCode) }
      onRunningChanged: if (!running && job.requested && !job.finished && !job.stopping) {
        Qt.callLater(function() {
          if (job && !job.finished) job.complete(-1)
        })
      }
    }
  }

  Process {
    id: pinsReadProcess
    command: []
    stdout: StdioCollector {
      id: pinsReadOutput
      waitForEnd: true
    }
    onExited: function(exitCode, exitStatus) { root.finishPinsRead(exitCode) }
  }

  Timer {
    id: pinsReadWatchdog
    interval: 5000
    repeat: false
    onTriggered: {
      if (!root.pinsReadInFlight) return
      root.pinsReadTimedOut = true
      if (pinsReadProcess.running) pinsReadProcess.signal(9)
      else root.finishPinsRead(-1)
    }
  }

  // Throttles favicon scans while scrolling; never restarted, so a continuous
  // scroll still queues the rows it rests on every interval.
  Timer {
    id: faviconScanTimer
    interval: 150
    repeat: false
    onTriggered: root.scanVisibleFavicons()
  }

  Timer {
    id: historyReloadTimer
    interval: 75
    repeat: false
    onTriggered: root.startHistoryRead()
  }

  Timer {
    id: footerNoticeTimer
    interval: 4000
    repeat: false
    onTriggered: root.footerNotice = ""
  }

  Timer {
    id: historyReadWatchdog
    interval: 5000
    repeat: false
    onTriggered: {
      if (!root.historyReadInFlight) return
      root.historyReadTimedOut = true
      if (historyReadProcess.running) historyReadProcess.signal(9)
      else root.finishHistoryRead(-1)
    }
  }


  PanelWindow {
    id: panel
    visible: root.opened && !root.externalBusy
    anchors { top: true; bottom: true; left: true; right: true }
    color: "transparent"
    WlrLayershell.namespace: "omarchy-clipboard"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.keyboardFocus: root.opened && !root.externalBusy ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None
    exclusionMode: ExclusionMode.Ignore

    Rectangle {
      anchors.fill: parent
      color: root.scrim
    }

    MouseArea {
      anchors.fill: parent
      onClicked: {
        if (root.listPickerOpen) root.dismissListPicker()
        else if (root.actionsOpen) root.closeActions()
        else root.close()
      }
    }

    RectangularShadow {
      visible: Color.shellValues["menu.shadow"] === "1"
      anchors.fill: card
      radius: card.radius
      blur: 32
      spread: 0
      offset: Qt.vector2d(0, 5)
      color: "#5c000000"
    }

    BorderSurface {
      id: card
      width: root.cardWidth
      height: root.cardHeight
      radius: root.cornerRadius
      anchors.centerIn: parent
      color: root.background
      borderSpec: root.borderSpec
      padding: root.contentMargin

      NativeDialogs.FileDialog {
        id: saveImageDialog
        property var actionRequest: null
        title: "Save image copy — existing files are never replaced"
        fileMode: NativeDialogs.FileDialog.SaveFile
        options: NativeDialogs.FileDialog.DontConfirmOverwrite
        onAccepted: root.saveImageCopy(actionRequest, selectedFile)
        onRejected: root.finishExternalAction(actionRequest, "", false)
      }

      MouseArea { anchors.fill: parent; onClicked: {} }

      Item {
        id: keyCatcher
        anchors.fill: parent
        z: root.clearConfirmOpen ? 20 : 0
        focus: true

        Keys.priority: Keys.BeforeItem
        Keys.onPressed: function(event) {
          if (root.clearConfirmOpen) {
            if (clearConfirm.handleKey(event)) event.accepted = true
            return
          }

          var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
          var shift = (event.modifiers & Qt.ShiftModifier) !== 0

          // While renaming, every key belongs to the name field. Escape still ends
          // the rename if the field has gone, so the overlay can never lock up.
          if (root.renaming) {
            if (event.key === Qt.Key_Escape) root.cancelRename(true)
            else if (root.renameField) root.renameField.forceActiveFocus()
            else root.cancelRename(true)
            event.accepted = true
            return
          }
          if (root.listPickerOpen) {
            if (event.key === Qt.Key_Escape || root.pickerCloseShortcut(event)) root.dismissListPicker()
            else listPickerSearch.forceActiveFocus()
            event.accepted = true
            return
          }
          if (root.actionsOpen) {
            actionsSearch.forceActiveFocus()
            event.accepted = true
            return
          }
          if (root.isActionsShortcut(event)) {
            root.toggleActions()
            event.accepted = true
            return
          }
          if (!root.editorOpen && root.isListPickerShortcut(event)) {
            root.openListPickerSave()
            event.accepted = true
            return
          }

          if (root.previewExpanded) {
            if (event.key === Qt.Key_Escape || (ctrl && event.key === Qt.Key_Space)) {
              root.closeExpandedPreview()
              event.accepted = true
            } else if (ctrl && event.key === Qt.Key_E && root.expandedKind === "text") {
              root.startEditor()
              event.accepted = true
            } else if (event.key === Qt.Key_F2 && previewPane.activeRow && previewPane.activeRow.stored) {
              root.startRename()
              event.accepted = true
            } else if (event.key === Qt.Key_PageUp) {
              expandedTextScroll.contentY = Math.max(0, expandedTextScroll.contentY - expandedTextScroll.height * 0.8)
              event.accepted = true
            } else if (event.key === Qt.Key_PageDown) {
              expandedTextScroll.contentY = Math.min(Math.max(0, expandedTextScroll.contentHeight - expandedTextScroll.height), expandedTextScroll.contentY + expandedTextScroll.height * 0.8)
              event.accepted = true
            }
            return
          }

          if (root.editorOpen) return

          if (root.isAllListsShortcut(event)) {
            root.openAllLists()
            event.accepted = true
          } else if (event.key === Qt.Key_Escape) {
            if (root.filterText) root.setFilter("")
            else root.close()
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_J) {
            root.select(1)
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_K) {
            root.select(-1)
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_Space) {
            root.openExpandedPreview()
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_E) {
            root.startEditor()
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_R) {
            root.scheduleHistoryReload()
            root.startPinsRead()
            event.accepted = true
          } else if (ctrl && event.key >= Qt.Key_1 && event.key <= Qt.Key_5) {
            root.setTypeFilter(root.typeFilters[event.key - Qt.Key_1])
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_T) {
            root.cycleTypeFilter(shift ? -1 : 1)
            event.accepted = true
          } else if (ctrl && event.key === Qt.Key_P) {
            root.togglePinAt(root.selectedIndex, false)
            event.accepted = true
          } else if (event.key === Qt.Key_F2) {
            root.startRename()
            event.accepted = true
          } else if (root.hasLists && (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab)
              && (event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) === 0) {
            root.cycleTab(event.key === Qt.Key_Backtab || shift ? -1 : 1)
            event.accepted = true
          } else if (Util.editsFilter(event, root.filterText)) {
            root.setFilter(Util.editedFilter(event, root.filterText))
            event.accepted = true
          } else if (event.key === Qt.Key_Delete) {
            if (shift) {
              if (!root.activeListId) root.requestClearHistory()
            } else {
              root.removeDisplayIndex(root.selectedIndex)
            }
            event.accepted = true
          } else if (event.key === Qt.Key_Up) {
            root.select(-1)
            event.accepted = true
          } else if (event.key === Qt.Key_Down) {
            root.select(1)
            event.accepted = true
          } else if (event.key === Qt.Key_PageUp) {
            root.select(-6)
            event.accepted = true
          } else if (event.key === Qt.Key_PageDown) {
            root.select(6)
            event.accepted = true
          } else if (event.key === Qt.Key_Home) {
            root.selectAbsolute(0)
            event.accepted = true
          } else if (event.key === Qt.Key_End) {
            root.selectAbsolute(displayModel.count - 1)
            event.accepted = true
          } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            if (root.cursorActive && (event.modifiers & Qt.AltModifier)) root.openIndex(root.selectedIndex)
            else if (root.cursorActive && shift) root.copyIndex(root.selectedIndex)
            else if (root.cursorActive) root.activateIndex(root.selectedIndex)
            else if (displayModel.count > 0) root.cursorActive = true
            event.accepted = true
          } else if (event.text && event.text.length === 1 && event.text.charCodeAt(0) >= 32 && event.text.charCodeAt(0) !== 127) {
            root.setFilter(root.filterText + event.text)
            event.accepted = true
          }
        }

        ConfirmDialog {
          id: clearConfirm
          anchors.fill: parent
          opened: root.clearConfirmOpen
          z: 10
          message: root.confirmKind === "list-remove"
            ? "Remove from " + root.confirmListName + "?"
            : root.confirmKind === "list-delete"
              ? ClipboardHistory.deleteListMessage(
                  (ClipboardHistory.findList(root.store, root.confirmListId) || { name: root.confirmListName }).name,
                  ClipboardHistory.listDeletionCounts(root.store, root.confirmListId)
                )
              : root.confirmKind === "unpin"
                ? "Delete this pinned entry? It is unpinned and removed from clipboard history."
                : ClipboardHistory.clearHistoryMessage(root.pins.length, ClipboardHistory.listedItemCount(root.store))
          confirmText: root.confirmKind === "list-remove" ? "Remove" : "Delete"
          background: root.background
          foreground: root.foreground
          scrim: root.scrim
          selectedBackground: root.selectedBackground
          selectedText: root.selectedText
          fontFamily: root.fontFamily
          cornerRadius: root.innerRadius
          onCanceled: root.cancelClearHistory()
          onConfirmed: root.confirmDialogAccepted()
        }
      }

      Column {
        id: normalView
        visible: !root.previewExpanded && !root.editorOpen
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset
        spacing: root.contentSpacing

        // The search field plus the extra gap below it. A separate zero-height spacer
        // would be skipped by Column together with its spacing when the theme's
        // spacing alone already equals searchGap.
        Item {
          width: parent.width
          height: root.searchFieldHeight + root.searchGap - root.contentSpacing

          Rectangle {
            id: searchField
            width: parent.width
            height: root.searchFieldHeight
            radius: root.innerRadius
            color: Util.alpha(root.foreground, 0.055)

            readonly property real inset: Math.max(Style.space(4), (height - filterBar.height) / 2)

            HugeIcon {
              id: searchGlyph
              anchors.left: parent.left
              anchors.leftMargin: Style.space(14)
              anchors.verticalCenter: parent.verticalCenter
              width: Style.font.heading + Style.space(2)
              height: width
              name: "search"
              color: root.foreground
              opacity: 0.58
            }

            Text {
              anchors.left: searchGlyph.right
              anchors.leftMargin: Style.space(10)
              anchors.right: filterBar.left
              anchors.rightMargin: Style.space(10)
              anchors.top: parent.top
              anchors.bottom: parent.bottom
              text: root.filterText || root.searchPlaceholder
              textFormat: Text.PlainText
              color: root.foreground
              opacity: root.filterText ? 1 : 0.58
              font.family: root.fontFamily
              font.pixelSize: Style.font.heading
              elide: Text.ElideRight
              verticalAlignment: Text.AlignVCenter
            }

            // Pills keep their full width until the query reaches its minimum, then flick.
            Flickable {
              id: filterBar
              anchors.right: parent.right
              anchors.rightMargin: searchField.inset
              anchors.verticalCenter: parent.verticalCenter
              width: Math.max(0, Math.min(filterPills.implicitWidth,
                searchField.width - searchField.inset - searchGlyph.x - searchGlyph.width - Style.space(20) - Style.space(96)))
              height: filterPills.implicitHeight
              contentWidth: filterPills.implicitWidth
              contentHeight: height
              flickableDirection: Flickable.HorizontalFlick
              boundsBehavior: Flickable.StopAtBounds
              interactive: contentWidth > width
              clip: true
              onWidthChanged: Qt.callLater(root.ensureActiveFilterVisible)
              onContentWidthChanged: Qt.callLater(root.ensureActiveFilterVisible)

              Row {
                id: filterPills
                spacing: Style.space(4)

                Repeater {
                  id: filterRepeater
                  model: root.typeFilters

                  FilterPill {
                    required property string modelData
                    filter: modelData
                  }
                }
              }
            }
          }
        }

        Item {
          id: contentArea
          width: parent.width
          height: Math.max(0, parent.height - root.searchFieldHeight - root.searchGap - root.footerHeight - root.contentSpacing)

          Row {
            anchors.fill: parent
            spacing: root.contentMargin

            Column {
              id: resultsPane
              width: (parent.width - parent.spacing) / 2
              height: parent.height
              spacing: root.contentSpacing

              Item {
                width: parent.width
                height: root.countHeaderHeight

                Text {
                  anchors.fill: parent
                  visible: !root.hasLists
                  leftPadding: Style.space(4)
                  text: root.historyStatus === "ok" || displayModel.count > 0
                    ? ClipboardHistory.entryCountLabel(displayModel.count, root.matchCount)
                    : ""
                  textFormat: Text.PlainText
                  color: root.foreground
                  opacity: 0.5
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.letterSpacing: root.captionLetterSpacing
                  elide: Text.ElideRight
                  verticalAlignment: Text.AlignVCenter
                }

                Flickable {
                  id: tabBar
                  anchors.fill: parent
                  visible: root.hasLists
                  contentWidth: tabRow.implicitWidth
                  contentHeight: height
                  flickableDirection: Flickable.HorizontalFlick
                  boundsBehavior: Flickable.StopAtBounds
                  interactive: contentWidth > width
                  clip: true
                  onWidthChanged: Qt.callLater(root.ensureActiveTabVisible)
                  onContentWidthChanged: Qt.callLater(root.ensureActiveTabVisible)

                  Row {
                    id: tabRow
                    height: parent.height
                    spacing: Style.space(4)

                    TabChip {
                      id: clipboardTab
                      listId: ""
                      label: "CLIPBOARD"
                      countLabel: root.activeListId === "" && (root.historyStatus === "ok" || displayModel.count > 0)
                        ? ClipboardHistory.tabCountLabel(displayModel.count, root.matchCount)
                        : ""
                    }

                    Repeater {
                      id: listTabRepeater
                      model: root.tabLists

                      TabChip {
                        required property var modelData
                        listId: String(modelData.id || "")
                        label: String(modelData.name || "").toUpperCase()
                        countLabel: root.activeListId === listId
                          ? ClipboardHistory.tabCountLabel(displayModel.count, root.matchCount)
                          : ""
                      }
                    }

                    TabButton {
                      objectName: "addListTab"
                      iconName: "add"
                      onClicked: root.openListPickerCreate()
                    }
                    TabButton {
                      objectName: "allListsTab"
                      iconName: "folder"
                      onClicked: root.openAllLists()
                    }
                  }
                }
              }

              ListView {
                id: resultList
                width: parent.width
                height: Math.max(0, parent.height - root.countHeaderHeight - parent.spacing)
                model: displayModel
                clip: true
                spacing: Style.space(4)
                boundsBehavior: Flickable.StopAtBounds
                keyNavigationEnabled: false
                interactive: !root.renaming
                // No off-screen delegates: rebuilding the model (clear + append) with the
                // default cache buffer leaves a pending incubation that Qt cancels with a
                // stale index ("DelegateModel::cancel: index out range") and that stops
                // cache pre-creation. The list holds at most ~110 simple rows.
                cacheBuffer: 0
                onContentYChanged: root.scheduleFaviconScan()
                onHeightChanged: root.scheduleFaviconScan()
                onCountChanged: root.scheduleFaviconScan()

                // Empty row sections hide captions. Keep the section property fixed:
                // switching it on a populated ListView crashes Qt 6.12.
                section.property: "section"
                section.criteria: ViewSection.FullString
                section.delegate: Text {
                  required property string section
                  width: resultList.width
                  height: section === "" ? 0 : root.sectionHeaderHeight
                  visible: section !== ""
                  leftPadding: Style.space(4)
                  text: section === "" ? ""
                    : ClipboardHistory.sectionCaption(section, root.sectionCount(section))
                  textFormat: Text.PlainText
                  color: root.foreground
                  opacity: 0.5
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.letterSpacing: root.captionLetterSpacing
                  elide: Text.ElideRight
                  verticalAlignment: Text.AlignVCenter
                }

                delegate: Rectangle {
                  id: row
                  required property int index
                  required property string entryType
                  required property string previewText
                  required property string title
                  required property string subtitle
                  required property string fullText
                  required property string previewImage
                  required property color swatchColor
                  required property string colorHex
                  required property string faviconHost
                  required property bool stored
                  required property string itemId
                  required property string section
                  required property bool pinned

                  readonly property bool hasCursor: root.cursorActive && index === root.selectedIndex
                  readonly property color contentColor: hasCursor ? root.selectedText : root.foreground
                  readonly property bool renamingRow: row.stored && root.renaming && row.itemId === root.renameItemId
                  readonly property bool pinHover: !row.pinned && row.entryType !== "oversized" && !root.renaming
                    && (rowMouse.containsMouse || pinMouse.containsMouse)

                  width: ListView.view.width
                  height: root.rowHeight
                  radius: root.innerRadius
                  color: hasCursor ? root.selectedBackground : "transparent"

                  Row {
                    // Above the row's paste area so the rename field receives its own clicks;
                    // nothing else in the row accepts pointer events.
                    z: 1
                    anchors.fill: parent
                    anchors.leftMargin: Style.space(10)
                    anchors.rightMargin: Style.space(14)
                    anchors.topMargin: Style.space(8)
                    anchors.bottomMargin: Style.space(8)
                    spacing: Style.space(12)

                    Item {
                      id: avatar
                      anchors.verticalCenter: parent.verticalCenter
                      width: Math.min(parent.height, Style.space(40))
                      height: width

                      readonly property bool isColor: row.colorHex.length > 0
                      readonly property bool pictured: thumbnail.status === Image.Ready
                      readonly property bool favicon: rowFavicon.status === Image.Ready
                      // A contrasting disc under a dark or light single-color favicon
                      // when this row's surface would hide it; only once it has loaded,
                      // so the fallback link icon never sits on one.
                      readonly property color plate: avatar.favicon && !avatar.isColor && !avatar.pictured
                        ? root.faviconPlateColor(row.faviconHost, root.faviconRevision, root.faviconColors,
                          row.hasCursor ? "selected" : "row")
                        : "transparent"

                      Rectangle {
                        anchors.fill: parent
                        visible: !avatar.isColor && !avatar.pictured
                        radius: width / 2
                        color: Util.alpha(row.contentColor, 0.08)
                      }

                      Rectangle {
                        anchors.centerIn: parent
                        width: Math.round(parent.width * 0.7)
                        height: width
                        visible: avatar.plate.a > 0
                        radius: width / 2
                        color: avatar.plate
                      }

                      HugeIcon {
                        anchors.centerIn: parent
                        width: Math.round(parent.width * 0.45)
                        height: width
                        visible: !avatar.isColor && !avatar.pictured && !avatar.favicon
                        name: row.previewImage ? "image" : (row.entryType === "link" ? "link" : (row.entryType === "file" ? "folder" : "text"))
                        color: row.contentColor
                        opacity: 0.85
                      }

                      // The site's favicon, centered on the tinted circle in place of the
                      // link icon; until it loads, or if it fails, the link icon stays.
                      Image {
                        id: rowFavicon
                        anchors.centerIn: parent
                        width: Math.round(parent.width * 0.5)
                        height: width
                        visible: avatar.favicon && !avatar.isColor && !avatar.pictured
                        source: row.entryType === "link" ? root.faviconSource(row.faviconHost, root.faviconRevision) : ""
                        sourceSize.width: Math.max(1, Math.ceil(width * Screen.devicePixelRatio))
                        sourceSize.height: Math.max(1, Math.ceil(height * Screen.devicePixelRatio))
                        fillMode: Image.PreserveAspectFit
                        asynchronous: true
                        smooth: true
                      }

                      Image {
                        id: thumbnail
                        anchors.fill: parent
                        visible: false
                        source: avatar.isColor || (row.stored && root.missingImageUrls[row.previewImage]) ? "" : row.previewImage
                        sourceSize.width: Math.max(1, Math.ceil(width * Screen.devicePixelRatio))
                        sourceSize.height: Math.max(1, Math.ceil(height * Screen.devicePixelRatio))
                        fillMode: Image.PreserveAspectCrop
                        asynchronous: true
                        smooth: true
                      }

                      Item {
                        id: avatarMask
                        anchors.fill: parent
                        visible: false
                        layer.enabled: avatar.pictured

                        Rectangle {
                          anchors.fill: parent
                          radius: width / 2
                          color: "black"
                        }
                      }

                      Loader {
                        anchors.fill: parent
                        active: avatar.pictured
                        sourceComponent: MultiEffect {
                          source: thumbnail
                          maskEnabled: true
                          maskSource: avatarMask
                          maskThresholdMin: 0.5
                          maskSpreadAtMin: 1.0
                        }
                      }

                      ColorSwatch {
                        anchors.fill: parent
                        visible: avatar.isColor
                        cornerRadius: width / 2
                        borderWidth: 0
                        value: row.swatchColor
                      }
                    }

                    Column {
                      anchors.verticalCenter: parent.verticalCenter
                      width: Math.max(0, parent.width - avatar.width - trailing.width - parent.spacing * 2)
                      spacing: Style.space(3)

                      Item {
                        width: parent.width
                        height: titleText.implicitHeight

                        Text {
                          id: titleText
                          width: parent.width
                          visible: !row.renamingRow
                          text: row.title
                          color: row.contentColor
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.title
                          elide: Text.ElideRight
                          wrapMode: Text.NoWrap
                          textFormat: Text.PlainText
                        }

                        // Inline pin name: prefilled and selected; Enter saves, Escape cancels.
                        Loader {
                          anchors.fill: parent
                          anchors.leftMargin: -Style.space(5)
                          anchors.topMargin: -Style.space(2)
                          anchors.bottomMargin: -Style.space(2)
                          active: row.renamingRow
                          sourceComponent: Rectangle {
                            color: Util.alpha(row.contentColor, 0.12)
                            radius: Math.min(height / 2, root.innerRadius)
                            border.width: Style.normalBorderWidth
                            border.color: Util.alpha(row.contentColor, 0.55)
                            // Keys the field does not use stop here instead of reaching other handlers.
                            Keys.onPressed: function(event) { event.accepted = true }

                            TextInput {
                              id: renameInput
                              anchors.fill: parent
                              anchors.leftMargin: Style.space(5)
                              anchors.rightMargin: Style.space(5)
                              verticalAlignment: TextInput.AlignVCenter
                              color: row.contentColor
                              selectionColor: Util.alpha(row.contentColor, 0.3)
                              selectedTextColor: row.contentColor
                              font.family: root.fontFamily
                              font.pixelSize: Style.font.title
                              maximumLength: ClipboardHistory.maxPinNameLength
                              clip: true
                              selectByMouse: true
                              activeFocusOnTab: false
                              onTextEdited: root.renameText = text

                              Keys.priority: Keys.BeforeItem
                              Keys.onPressed: function(event) {
                                if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                                  var value = renameInput.text
                                  Qt.callLater(function() { root.commitRename(value) })
                                  event.accepted = true
                                } else if (event.key === Qt.Key_Escape) {
                                  Qt.callLater(function() { root.cancelRename(true) })
                                  event.accepted = true
                                }
                              }

                              Component.onCompleted: {
                                renameInput.text = root.renameText
                                root.renameField = renameInput
                                renameInput.forceActiveFocus()
                                if (root.renameSelectAll) {
                                  renameInput.selectAll()
                                  root.renameSelectAll = false
                                } else {
                                  renameInput.cursorPosition = renameInput.length
                                }
                              }
                              Component.onDestruction: if (root.renameField === renameInput) root.renameField = null
                            }
                          }
                        }
                      }

                      Text {
                        width: parent.width
                        text: row.subtitle
                        color: row.contentColor
                        opacity: 0.65
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.caption
                        elide: Text.ElideRight
                        wrapMode: Text.NoWrap
                        textFormat: Text.PlainText
                      }
                    }

                    // Each numbered section starts at 01.
                    Item {
                      id: trailing
                      anchors.verticalCenter: parent.verticalCenter
                      width: Math.ceil(ordinalMetrics.advanceWidth)
                      height: parent.height

                      readonly property int ordinal: root.sectionPosition(row.index, row.section)

                      Text {
                        anchors.fill: parent
                        visible: !row.pinned && !row.pinHover
                        text: (trailing.ordinal < 10 ? "0" : "") + trailing.ordinal
                        textFormat: Text.PlainText
                        color: row.contentColor
                        opacity: row.hasCursor ? 0.7 : 0.35
                        font: ordinalMetrics.font
                        horizontalAlignment: Text.AlignRight
                        verticalAlignment: Text.AlignVCenter
                      }

                      HugeIcon {
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        width: Style.font.title + Style.space(2)
                        height: width
                        visible: row.pinned || row.pinHover
                        name: "pin"
                        filled: row.pinned
                        color: row.contentColor
                        opacity: row.pinned
                          ? (row.hasCursor || pinMouse.containsMouse ? 0.9 : 0.6)
                          : (pinMouse.containsMouse ? 0.85 : 0.4)
                      }
                    }
                  }

                  MouseArea {
                    id: rowMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onPositionChanged: function(mouse) { if (!root.renaming) root.selectFromPointer(row.index, row, mouse) }
                    onClicked: {
                      // A click outside the rename field only ends the rename.
                      if (root.renaming) {
                        root.cancelRename(true)
                        return
                      }
                      root.cursorActive = true
                      root.selectedIndex = row.index
                      root.activateIndex(row.index)
                    }
                  }

                  // Above the row: clicking the trailing pin pins or unpins instead of pasting.
                  MouseArea {
                    id: pinMouse
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.bottom: parent.bottom
                    width: trailing.width + Style.space(14) + Style.space(6)
                    z: 2
                    // Oversized text cannot be pinned; its right side pastes like the rest of the row.
                    enabled: row.pinned || row.entryType !== "oversized"
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                      if (root.renaming) root.cancelRename(true)
                      else root.togglePinAt(row.index, false)
                    }
                  }
                }
              }
            }

            Rectangle {
              id: previewPane
              width: parent.width - resultsPane.width - parent.spacing
              height: parent.height
              visible: displayModel.count > 0
              radius: root.innerRadius
              color: Util.alpha(root.foreground, 0.035)
              border.width: Style.normalBorderWidth
              border.color: Util.alpha(root.border, 0.22)

              readonly property real padding: Style.space(16)
              property var activeRow: displayModel.count > 0 && root.selectedIndex >= 0 && root.selectedIndex < displayModel.count ? displayModel.get(root.selectedIndex) : null
              readonly property bool showMembershipChips: !!previewPane.activeRow
                && previewPane.activeRow.entryType !== "oversized"
                && root.pinsStatus === "ok"
              readonly property string activeItemId: !previewPane.showMembershipChips ? ""
                : (previewPane.activeRow.stored
                  ? previewPane.activeRow.itemId
                  : ClipboardHistory.findSavedItem(root.store, root.history[previewPane.activeRow.historyIndex]))
              readonly property var membershipLabels: ClipboardHistory.membershipChipLabels(
                ClipboardHistory.itemListNames(root.store, previewPane.activeItemId)
              )

              Text {
                id: previewCaption
                anchors.left: parent.left
                anchors.leftMargin: previewPane.padding
                anchors.right: membershipChips.visible ? membershipChips.left : parent.right
                anchors.rightMargin: membershipChips.visible ? Style.space(8) : previewPane.padding
                anchors.top: parent.top
                anchors.topMargin: previewPane.padding
                text: !previewPane.activeRow ? "" : ClipboardHistory.previewCaption(previewPane.activeRow.entryType,
                  root.sectionPosition(root.selectedIndex, previewPane.activeRow.section),
                  root.sectionCount(previewPane.activeRow.section), previewPane.activeRow.section)
                textFormat: Text.PlainText
                color: root.foreground
                opacity: 0.5
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.letterSpacing: root.captionLetterSpacing
                elide: Text.ElideRight
              }

              Row {
                id: membershipChips
                objectName: "membershipChips"
                readonly property real chipHeight: Style.font.caption + Style.space(6)
                // Two name chips share what the pane can spare beside a short caption, so
                // they never push past the pane on a narrow card.
                readonly property real labelMaxWidth: Math.max(Style.space(32), Math.min(Style.space(96),
                  Math.floor((previewPane.width - previewPane.padding * 2 - Style.space(120)) / 2)))
                visible: previewPane.showMembershipChips
                anchors.right: parent.right
                anchors.rightMargin: previewPane.padding
                anchors.verticalCenter: previewCaption.verticalCenter
                spacing: Style.space(4)

                Repeater {
                  model: previewPane.membershipLabels

                  Rectangle {
                    id: memberChip
                    required property string modelData
                    width: memberChipLabel.width + Style.space(12)
                    height: membershipChips.chipHeight
                    radius: Math.min(height / 2, root.innerRadius)
                    color: memberChipMouse.containsMouse
                      ? Style.hoverFillFor(root.foreground, root.selectedText)
                      : Util.alpha(root.foreground, 0.07)

                    Text {
                      id: memberChipLabel
                      anchors.centerIn: parent
                      width: Math.min(implicitWidth, membershipChips.labelMaxWidth)
                      text: memberChip.modelData
                      textFormat: Text.PlainText
                      color: root.foreground
                      opacity: 0.75
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      elide: Text.ElideRight
                    }

                    MouseArea {
                      id: memberChipMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.openListPickerSave()
                    }
                  }
                }

                Rectangle {
                  id: addMembershipChip
                  objectName: "addMembershipChip"
                  readonly property bool hasMembership: previewPane.membershipLabels.length > 0
                  width: hasMembership
                    ? Math.max(membershipChips.chipHeight, addMembershipRow.implicitWidth + Style.space(10))
                    : addMembershipRow.implicitWidth + Style.space(12)
                  height: membershipChips.chipHeight
                  radius: Math.min(height / 2, root.innerRadius)
                  color: addMembershipMouse.containsMouse
                    ? Style.hoverFillFor(root.foreground, root.selectedText)
                    : Util.alpha(root.foreground, 0.07)

                  Row {
                    id: addMembershipRow
                    anchors.centerIn: parent
                    spacing: Style.space(3)

                    HugeIcon {
                      anchors.verticalCenter: parent.verticalCenter
                      width: Style.font.caption
                      height: width
                      name: "add"
                      color: root.foreground
                      opacity: 0.75
                    }

                    Text {
                      visible: !addMembershipChip.hasMembership
                      anchors.verticalCenter: parent.verticalCenter
                      text: "List"
                      textFormat: Text.PlainText
                      color: root.foreground
                      opacity: 0.75
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                    }
                  }

                  MouseArea {
                    id: addMembershipMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.openListPickerSave()
                  }
                }
              }

              Text {
                id: previewDetails
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.margins: previewPane.padding
                text: previewPane.activeRow ? previewPane.activeRow.subtitle : ""
                textFormat: Text.PlainText
                color: root.foreground
                opacity: 0.6
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
              }

              SavedItemTitle {
                id: previewName
                objectName: "previewName"
                itemName: previewPane.activeRow && previewPane.activeRow.stored ? previewPane.activeRow.name : ""
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.leftMargin: previewPane.padding
                anchors.rightMargin: previewPane.padding
                anchors.top: previewCaption.bottom
                anchors.topMargin: visible ? Style.space(8) : 0
              }

              Item {
                id: previewBody
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: previewName.bottom
                anchors.bottom: previewDetails.top
                anchors.leftMargin: previewPane.padding
                anchors.rightMargin: previewPane.padding
                anchors.topMargin: Style.space(12)
                anchors.bottomMargin: Style.space(12)
                clip: true

                // Links: the site's favicon (link icon until it loads or if it fails)
                // next to the host, above the URL.
                Row {
                  id: previewLinkHeader
                  readonly property bool shown: !!previewPane.activeRow && previewPane.activeRow.entryType === "link"
                  readonly property bool favicon: previewFavicon.status === Image.Ready
                  visible: shown
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.top: parent.top
                  height: shown ? Style.space(32) : 0
                  spacing: Style.space(10)

                  Item {
                    id: previewFaviconFrame
                    width: parent.height
                    height: parent.height
                    // As on the row avatar: a disc filling the frame, with the favicon
                    // inset on it, only when the preview surface would hide it.
                    readonly property color plate: previewLinkHeader.shown && previewLinkHeader.favicon
                      ? root.faviconPlateColor(previewPane.activeRow.faviconHost, root.faviconRevision,
                        root.faviconColors, "preview")
                      : "transparent"
                    readonly property bool plated: plate.a > 0

                    Rectangle {
                      anchors.fill: parent
                      visible: previewFaviconFrame.plated
                      radius: width / 2
                      color: previewFaviconFrame.plate
                    }

                    Image {
                      id: previewFavicon
                      anchors.centerIn: parent
                      width: previewFaviconFrame.plated ? Math.round(parent.width * 0.68) : parent.width
                      height: width
                      visible: previewLinkHeader.favicon
                      source: previewLinkHeader.shown
                        ? root.faviconSource(previewPane.activeRow.faviconHost, root.faviconRevision) : ""
                      // Sized from the frame, not the image, so the inset never reloads it.
                      sourceSize.width: Math.max(1, Math.ceil(parent.width * Screen.devicePixelRatio))
                      sourceSize.height: Math.max(1, Math.ceil(parent.height * Screen.devicePixelRatio))
                      fillMode: Image.PreserveAspectFit
                      asynchronous: true
                      smooth: true
                    }

                    HugeIcon {
                      anchors.centerIn: parent
                      width: Math.round(parent.width * 0.75)
                      height: width
                      visible: !previewLinkHeader.favicon
                      name: "link"
                      opacity: 0.85
                    }
                  }

                  Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: Math.max(0, parent.width - parent.height - parent.spacing)
                    text: previewLinkHeader.shown ? previewPane.activeRow.linkDomain : ""
                    textFormat: Text.PlainText
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.heading
                    font.bold: true
                    elide: Text.ElideRight
                  }
                }

                Flickable {
                  id: compactTextScroll
                  visible: previewPane.activeRow && !previewPane.activeRow.previewImage && !previewPane.activeRow.colorHex
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.bottom: parent.bottom
                  anchors.top: previewLinkHeader.shown ? previewLinkHeader.bottom : parent.top
                  anchors.topMargin: previewLinkHeader.shown ? Style.space(12) : 0
                  clip: true
                  contentWidth: width
                  contentHeight: Math.max(height, compactPreviewText.implicitHeight)
                  boundsBehavior: Flickable.StopAtBounds

                  Text {
                    id: compactPreviewText
                    width: compactTextScroll.width
                    text: previewPane.activeRow ? previewPane.activeRow.fullText : ""
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.title
                    wrapMode: Text.WrapAnywhere
                    textFormat: Text.PlainText
                  }
                }

                ImageStatusLabel {
                  anchors.centerIn: parent
                  fileStatus: previewPane.activeRow ? (root.missingImageUrls[previewPane.activeRow.previewImage] || "") : ""
                  visible: !!previewPane.activeRow && previewPane.activeRow.stored && previewPane.activeRow.entryType === "image"
                    && (!!fileStatus || compactImage.status === Image.Error)
                }

                // A rebuild empties the model before refilling it, so activeRow is null
                // for a moment. The source keeps its URL through that gap: set back to the
                // same URL it does not reload. Cleared, a preview-sized screenshot is
                // over Qt's 2 MB cache for released images and is decoded again, blank
                // meanwhile, which flashed the preview when the saved-item read finished.
                // The value falls back to the current source as well, because it can
                // update before `when` does.
                Binding {
                  target: compactImage
                  property: "source"
                  when: !!previewPane.activeRow
                  restoreMode: Binding.RestoreNone
                  value: !previewPane.activeRow ? compactImage.source
                    : !(previewPane.activeRow.stored && root.missingImageUrls[previewPane.activeRow.previewImage])
                      ? previewPane.activeRow.previewImage : ""
                }

                Image {
                  id: compactImage
                  // The file last shown in full. Each open gives the panel a new window,
                  // and its pixel ratio reloads the image although source and size are
                  // unchanged; the picture stays up through that reload. A different
                  // file is never retained, so the preview never shows the previous entry.
                  property string shownSource: ""
                  onStatusChanged: if (status === Image.Ready) shownSource = String(source)
                  retainWhileLoading: String(source) !== "" && String(source) === shownSource
                  visible: previewPane.activeRow && previewPane.activeRow.previewImage
                  anchors.fill: parent
                  sourceSize.width: root.cardMaxWidth
                  sourceSize.height: root.cardMaxHeight
                  fillMode: Image.PreserveAspectFit
                  asynchronous: true
                  smooth: true
                }

                ColorPreview {
                  visible: previewPane.activeRow && previewPane.activeRow.colorHex.length > 0
                  anchors.centerIn: parent
                  value: previewPane.activeRow
                  swatchSize: Math.min(Style.space(170), previewBody.width * 0.6,
                    previewBody.height - (previewName.visible ? labelHeight
                      : Style.font.heading + Style.font.caption * 2 + Style.space(12) * 4))
                }
              }
            }
          }

          Column {
            anchors.centerIn: parent
            spacing: Style.space(8)
            visible: displayModel.count === 0

            HugeIcon {
              anchors.horizontalCenter: parent.horizontalCenter
              width: Style.font.displayLarge
              height: width
              name: "clipboard"
              color: root.selectedText
              opacity: 0.8
            }

            Text {
              anchors.horizontalCenter: parent.horizontalCenter
              width: Math.min(implicitWidth, contentArea.width)
              text: root.emptyTitle
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.7
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              horizontalAlignment: Text.AlignHCenter
              elide: Text.ElideRight
            }

            Text {
              anchors.horizontalCenter: parent.horizontalCenter
              width: Math.min(implicitWidth, contentArea.width)
              visible: root.emptyDetail !== ""
              text: root.emptyDetail
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.5
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              horizontalAlignment: Text.AlignHCenter
              elide: Text.ElideRight
            }
          }
        }

        Text {
          id: footerText
          width: Math.max(0, parent.width - actionsButton.width - root.contentSpacing)
          height: root.footerHeight
          text: root.historyError || root.pinsError || root.footerNotice || fittingHints.text
          readonly property TextMetrics fittingHints: fullHints.advanceWidth <= width ? fullHints
            : shortHints.advanceWidth <= width ? shortHints
            : compactHints.advanceWidth <= width ? compactHints
            : narrowHints.advanceWidth <= width ? narrowHints
            : minimalHints.advanceWidth <= width ? minimalHints : essentialHints
          TextMetrics { id: fullHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 0) }
          TextMetrics { id: shortHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 1) }
          TextMetrics { id: compactHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 2) }
          TextMetrics { id: narrowHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 3) }
          TextMetrics { id: minimalHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 4) }
          TextMetrics { id: essentialHints; font: footerText.font; text: ClipboardHistory.footerHints(root.hasLists, 5) }
          textFormat: Text.PlainText
          color: root.foreground
          opacity: root.historyError || root.pinsError ? 0.9 : (root.footerNotice ? 0.75 : 0.5)
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: Text.ElideRight
          verticalAlignment: Text.AlignVCenter
        }
      }

      Item {
        id: expandedView
        visible: root.previewExpanded
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset

        Text {
          id: expandedTitle
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: parent.top
          height: root.headerHeight
          text: root.expandedKind === "image" ? "Image preview" : root.expandedKind === "color" ? "Color preview" : "Text preview"
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.heading
          font.bold: true
          verticalAlignment: Text.AlignVCenter
        }

        Text {
          anchors.right: parent.right
          anchors.rightMargin: actionsButton.width + root.contentSpacing
          anchors.verticalCenter: expandedTitle.verticalCenter
          text: "Ctrl+Space or Esc to return"
          color: root.foreground
          opacity: 0.5
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        SavedItemTitle {
          id: expandedName
          objectName: "expandedName"
          itemName: previewName.itemName
          width: parent.width
          anchors.top: expandedTitle.bottom
        }

        Item {
          id: expandedBody
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: expandedName.bottom
          anchors.topMargin: expandedName.visible ? Style.space(12) : 0
          anchors.bottom: expandedTruncation.top
        }

        ImageStatusLabel {
          anchors.centerIn: expandedBody
          fileStatus: root.missingImageUrls[root.expandedImage] || ""
          visible: root.expandedKind === "image" && !!previewPane.activeRow && previewPane.activeRow.stored
            && previewPane.activeRow.entryType === "image"
            && (!!fileStatus || expandedPicture.status === Image.Error)
        }

        Image {
          id: expandedPicture
          visible: root.expandedKind === "image"
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: expandedBody.top
          anchors.bottom: expandedTruncation.top
          source: root.expandedSource && root.expandedSource.itemId && root.missingImageUrls[root.expandedImage] ? "" : root.expandedImage
          sourceSize.width: root.cardMaxWidth
          sourceSize.height: root.cardMaxHeight
          fillMode: Image.PreserveAspectFit
          asynchronous: true
          smooth: true
        }

        ColorPreview {
          visible: root.expandedKind === "color"
          anchors.centerIn: expandedName.visible ? expandedBody : parent
          value: root.expandedColor
          swatchSize: Math.min(Style.space(320), expandedView.width * 0.55,
            expandedName.visible ? expandedBody.height - labelHeight : Infinity)
          hexFontSize: Style.font.display
        }

        Flickable {
          id: expandedTextScroll
          visible: root.expandedKind === "text"
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: expandedBody.top
          anchors.bottom: expandedTruncation.top
          clip: true
          contentWidth: width
          contentHeight: Math.max(height, expandedTextItem.implicitHeight)
          boundsBehavior: Flickable.StopAtBounds

          Text {
            id: expandedTextItem
            width: expandedTextScroll.width
            text: root.expandedText
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.title
            wrapMode: Text.WrapAnywhere
            textFormat: Text.PlainText
          }
        }

        Text {
          id: expandedTruncation
          readonly property bool hasError: !!(root.historyError || root.pinsError)
          readonly property bool truncatedText: root.expandedKind === "text" && root.expandedTruncated
          visible: hasError || !!root.footerNotice || truncatedText
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          height: visible ? root.footerHeight : 0
          text: root.historyError || root.pinsError || root.footerNotice
            || "Preview capped at 64 KiB; Ctrl+E opens the complete text"
          textFormat: Text.PlainText
          color: hasError || (!root.footerNotice && truncatedText) ? Color.urgent : root.foreground
          opacity: !hasError && root.footerNotice ? 0.75 : 1
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: Text.ElideRight
          verticalAlignment: Text.AlignVCenter
        }
      }

      Item {
        id: editorView
        visible: root.editorOpen
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset

        Text {
          id: editorTitle
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: parent.top
          height: root.headerHeight
          text: "Edit clipboard text"
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.heading
          font.bold: true
          verticalAlignment: Text.AlignVCenter
        }

        Text {
          anchors.right: parent.right
          anchors.rightMargin: actionsButton.width + root.contentSpacing
          anchors.verticalCenter: editorTitle.verticalCenter
          text: "Ctrl+Enter paste  ·  Ctrl+Shift+Enter or Ctrl+S copy  ·  Esc cancel"
          color: root.foreground
          opacity: 0.5
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        Rectangle {
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: editorTitle.bottom
          anchors.bottom: editorErrorText.top
          color: Util.alpha(root.foreground, 0.035)
          radius: root.innerRadius
          border.width: Style.normalBorderWidth
          border.color: Util.alpha(root.border, 0.5)

          Flickable {
            id: editorScroll
            anchors.fill: parent
            anchors.margins: Style.space(14)
            clip: true
            contentWidth: width
            contentHeight: Math.max(height, textEditor.implicitHeight)
            boundsBehavior: Flickable.StopAtBounds

            TextEdit {
              id: textEditor
              width: editorScroll.width
              height: Math.max(editorScroll.height, implicitHeight)
              color: root.foreground
              selectionColor: root.selectedBackground
              selectedTextColor: root.selectedText
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              wrapMode: TextEdit.WrapAnywhere
              textFormat: TextEdit.PlainText
              selectByMouse: true
              persistentSelection: true

              onTextChanged: {
                if (root.editorTextGuardActive || text === root.editorDisplayText) return
                if (text.length <= ClipboardHistory.maxEntryTextLength) {
                  root.editorAcceptedText = text
                  root.editorDisplayText = text
                  if (root.editorError === "Clipboard text exceeds the 1 MiB limit")
                    root.editorError = ""
                  return
                }

                root.editorTextGuardActive = true
                text = root.editorAcceptedText
                root.editorTextGuardActive = false
                root.editorError = "Clipboard text exceeds the 1 MiB limit"
              }

              onCursorRectangleChanged: {
                if (cursorRectangle.y < editorScroll.contentY)
                  editorScroll.contentY = cursorRectangle.y
                else if (cursorRectangle.y + cursorRectangle.height > editorScroll.contentY + editorScroll.height)
                  editorScroll.contentY = cursorRectangle.y + cursorRectangle.height - editorScroll.height
              }

              Keys.priority: Keys.BeforeItem
              Keys.onPressed: function(event) {
                var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
                var shift = (event.modifiers & Qt.ShiftModifier) !== 0
                if (root.isActionsShortcut(event)) {
                  root.toggleActions()
                  event.accepted = true
                  return
                }
                if (event.key === Qt.Key_Escape) {
                  root.closeEditor()
                  event.accepted = true
                } else if (ctrl && shift && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
                  root.finishEditing(true)
                  event.accepted = true
                } else if (ctrl && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) {
                  root.finishEditing(false)
                  event.accepted = true
                } else if (ctrl && event.key === Qt.Key_S) {
                  root.finishEditing(true)
                  event.accepted = true
                }
              }
            }
          }
        }

        Text {
          id: editorErrorText
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          height: root.editorError ? root.footerHeight : 0
          text: root.editorError
          textFormat: Text.PlainText
          color: Color.urgent
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          verticalAlignment: Text.AlignVCenter
        }
      }

      Button {
        id: actionsButton
        anchors.right: parent.right
        anchors.rightMargin: card.contentRightInset
        y: root.previewExpanded || root.editorOpen
          ? card.contentTopInset + (root.headerHeight - height) / 2
          : card.height - card.contentBottomInset - (root.footerHeight + height) / 2
        height: Math.max(Style.space(24), implicitHeight)
        text: "Actions · Ctrl+."
        visible: !root.clearConfirmOpen
        foreground: root.foreground
        accent: root.selectedText
        background: Util.alpha(root.foreground, 0.055)
        fontFamily: root.fontFamily
        fontSize: Style.font.caption
        horizontalPadding: Style.space(10)
        verticalPadding: Style.space(2)
        radius: Math.min(height / 2, root.innerRadius)
        onClicked: root.toggleActions()
      }

      FocusScope {
        id: actionsOverlay
        anchors.fill: parent
        visible: root.actionsOpen
        z: 30
        Keys.priority: Keys.AfterItem
        Keys.onPressed: function(event) { event.accepted = true }
        Keys.onReleased: function(event) { event.accepted = true }

        Rectangle {
          anchors.fill: parent
          radius: root.cornerRadius
          color: root.scrim
        }
        MouseArea {
          anchors.fill: parent
          hoverEnabled: true
          onClicked: root.closeActions()
          onWheel: function(wheel) { wheel.accepted = true }
        }

        RectangularShadow {
          visible: Color.shellValues["menu.shadow"] === "1"
          anchors.fill: actionsCard
          radius: actionsCard.radius
          blur: 28
          spread: 0
          offset: Qt.vector2d(0, 5)
          color: "#5c000000"
        }

        BorderSurface {
          id: actionsCard
          readonly property real actionHeight: Math.max(Style.space(36), Style.font.caption + Style.space(16))
          readonly property real separatorHeight: Style.space(8)
          readonly property real maximumHeight: Math.max(0, card.height - anchors.bottomMargin - card.contentTopInset)
          width: Math.max(0, Math.min(Style.space(430), parent.width - root.contentMargin * 2))
          // Fixed size for every entry and query: room for eight actions plus the
          // destructive separator, so filtering never moves or resizes the card.
          height: Math.min(maximumHeight,
            contentTopInset + contentBottomInset + actionsHeading.height
              + actionsSearchFrame.height + root.contentSpacing * 2
              + 8 * actionHeight + separatorHeight)
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          anchors.rightMargin: card.contentRightInset
          anchors.bottomMargin: card.contentBottomInset + root.footerHeight + root.contentSpacing
          color: root.background
          borderSpec: root.borderSpec
          radius: root.innerRadius
          padding: root.contentMargin

          MouseArea {
            anchors.fill: parent
            onClicked: actionsSearch.forceActiveFocus()
            onWheel: function(wheel) { wheel.accepted = true }
          }

          Item {
            anchors.fill: parent
            anchors.topMargin: actionsCard.contentTopInset
            anchors.rightMargin: actionsCard.contentRightInset
            anchors.bottomMargin: actionsCard.contentBottomInset
            anchors.leftMargin: actionsCard.contentLeftInset
            clip: true

            Text {
              id: actionsHeading
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              height: Style.font.title + Style.space(6)
              text: "Actions"
              textFormat: Text.PlainText
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              font.bold: true
            }

            Rectangle {
              id: actionsSearchFrame
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: actionsHeading.bottom
              anchors.topMargin: root.contentSpacing
              height: Math.max(Style.space(38), Style.font.title + Style.space(16))
              color: Util.alpha(root.foreground, 0.035)
              border.width: Style.normalBorderWidth
              border.color: root.border
              radius: Math.min(height / 2, root.innerRadius)

              TextInput {
                id: actionsSearch
                anchors.fill: parent
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(10)
                text: root.actionsQuery
                onTextEdited: root.actionsQuery = text
                color: root.foreground
                selectionColor: root.selectedBackground
                selectedTextColor: root.selectedText
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                verticalAlignment: TextInput.AlignVCenter
                selectByMouse: true
                clip: true
                activeFocusOnTab: false
                Keys.priority: Keys.BeforeItem
                Keys.onPressed: function(event) {
                  var ctrl = event.modifiers === Qt.ControlModifier
                  if (event.key === Qt.Key_Escape || root.isActionsShortcut(event)) {
                    root.closeActions()
                  } else if (event.key === Qt.Key_Up || (ctrl && event.key === Qt.Key_K)) {
                    root.selectAction(-1)
                  } else if (event.key === Qt.Key_Down || (ctrl && event.key === Qt.Key_J)) {
                    root.selectAction(1)
                  } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter)
                      && (event.modifiers === Qt.NoModifier || event.modifiers === Qt.KeypadModifier)) {
                    root.executeAction(root.actionsSelectedIndex)
                  } else if (event.key !== Qt.Key_Tab && event.key !== Qt.Key_Backtab) {
                    event.accepted = false
                    return
                  }
                  event.accepted = true
                }
              }

              Text {
                anchors.fill: actionsSearch
                visible: actionsSearch.text.length === 0
                text: "Search actions…"
                textFormat: Text.PlainText
                color: root.foreground
                opacity: 0.5
                font: actionsSearch.font
                verticalAlignment: Text.AlignVCenter
              }
            }

            ListView {
              id: actionsList
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.rightMargin: actionsScrollIndicator.visible ? Style.space(9) : 0
              anchors.top: actionsSearchFrame.bottom
              anchors.topMargin: root.contentSpacing
              anchors.bottom: parent.bottom
              model: root.matchingActions
              currentIndex: root.actionsSelectedIndex
              clip: true
              boundsBehavior: Flickable.StopAtBounds

              Controls.ScrollIndicator.vertical: Controls.ScrollIndicator {
                id: actionsScrollIndicator
                parent: actionsList.parent
                anchors.top: actionsList.top
                anchors.bottom: actionsList.bottom
                anchors.right: parent.right
                width: Style.space(3)
                padding: 0
                visible: actionsList.height > 0 && actionsList.contentHeight > actionsList.height
                contentItem: Rectangle {
                  implicitWidth: Style.space(3)
                  implicitHeight: Style.space(12)
                  radius: width / 2
                  color: Util.alpha(root.foreground, 0.55)
                }
              }

              delegate: Item {
                id: actionRow
                required property int index
                required property var modelData
                readonly property bool separated: modelData.destructive === true && index > 0
                  && root.matchingActions[index - 1].destructive !== true
                width: ListView.view.width
                height: actionsCard.actionHeight + (separated ? actionsCard.separatorHeight : 0)

                Rectangle {
                  visible: actionRow.separated
                  width: parent.width
                  height: Style.normalBorderWidth
                  y: (actionsCard.separatorHeight - height) / 2
                  color: root.border
                  opacity: 0.5
                }

                Button {
                  width: parent.width
                  height: actionsCard.actionHeight
                  anchors.bottom: parent.bottom
                  text: actionRow.modelData.label
                  leftAlign: true
                  hasCursor: root.actionsSelectedIndex === actionRow.index
                  foreground: actionRow.modelData.destructive ? Color.urgent : root.foreground
                  accent: actionRow.modelData.destructive ? Color.urgent : root.selectedText
                  fontFamily: root.fontFamily
                  fontSize: Style.font.caption
                  horizontalPadding: Style.space(10)
                  verticalPadding: Style.space(4)
                  radius: Math.min(height / 2, root.innerRadius)
                  onClicked: root.executeAction(actionRow.index)

                  Text {
                    anchors.right: parent.right
                    anchors.rightMargin: Style.space(10)
                    anchors.verticalCenter: parent.verticalCenter
                    text: actionRow.modelData.shortcut || ""
                    textFormat: Text.PlainText
                    color: root.foreground
                    opacity: 0.5
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.caption
                  }
                }
              }
            }

            Text {
              anchors.centerIn: actionsList
              visible: root.matchingActions.length === 0
              text: "No matching actions"
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
          }
        }
      }

      FocusScope {
        id: listPickerOverlay
        anchors.fill: parent
        visible: root.listPickerOpen
        z: 30
        Keys.priority: Keys.AfterItem
        Keys.onPressed: function(event) { event.accepted = true }
        Keys.onReleased: function(event) { event.accepted = true }

        Rectangle {
          anchors.fill: parent
          radius: root.cornerRadius
          color: root.scrim
        }
        MouseArea {
          anchors.fill: parent
          hoverEnabled: true
          onClicked: root.dismissListPicker()
          onWheel: function(wheel) { wheel.accepted = true }
        }

        RectangularShadow {
          visible: Color.shellValues["menu.shadow"] === "1"
          anchors.fill: listPickerCard
          radius: listPickerCard.radius
          blur: 28
          spread: 0
          offset: Qt.vector2d(0, 5)
          color: "#5c000000"
        }

        BorderSurface {
          id: listPickerCard
          objectName: "listPickerCard"
          readonly property real rowItemHeight: Math.max(Style.space(36), Style.font.caption + Style.space(16))
          // Fixed for every mode, so the card keeps one size; create mode leaves it empty.
          readonly property real subtitleSlotHeight: Style.font.caption + Style.space(6)
          readonly property real maximumHeight: Math.max(0, card.height - anchors.bottomMargin - card.contentTopInset)
          width: Math.max(0, Math.min(Style.space(430), parent.width - root.contentMargin * 2))
          height: Math.min(maximumHeight,
            contentTopInset + contentBottomInset + listPickerHeading.height
              + listPickerSearchFrame.height + root.contentSpacing * 2
              + subtitleSlotHeight + 8 * rowItemHeight)
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          anchors.rightMargin: card.contentRightInset
          anchors.bottomMargin: card.contentBottomInset + root.footerHeight + root.contentSpacing
          color: root.background
          borderSpec: root.borderSpec
          radius: root.innerRadius
          padding: root.contentMargin

          MouseArea {
            anchors.fill: parent
            onClicked: listPickerSearch.forceActiveFocus()
            onWheel: function(wheel) { wheel.accepted = true }
          }

          Item {
            anchors.fill: parent
            anchors.topMargin: listPickerCard.contentTopInset
            anchors.rightMargin: listPickerCard.contentRightInset
            anchors.bottomMargin: listPickerCard.contentBottomInset
            anchors.leftMargin: listPickerCard.contentLeftInset
            clip: true

            Text {
              id: listPickerHeading
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              height: Style.font.title + Style.space(6)
              text: root.listPickerMode === "create"
                ? "New list"
                : root.listPickerMode === "rename"
                  ? "Rename list"
                  : root.listPickerMode === "lists" ? "Lists" : "Save to list"
              textFormat: Text.PlainText
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              font.bold: true
            }

            Text {
              id: listPickerSubtitleText
              readonly property string subtitleValue: root.listPickerMode === "create"
                ? ""
                : root.listPickerMode === "rename"
                  ? (root.listPickerRenameTarget ? root.listPickerRenameTarget.name : root.listPickerSubtitle)
                  : root.listPickerSubtitle
              visible: subtitleValue.length > 0
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: listPickerHeading.bottom
              anchors.topMargin: Style.space(2)
              height: visible ? Style.font.caption + Style.space(4) : 0
              text: subtitleValue
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
            }

            Rectangle {
              id: listPickerSearchFrame
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: listPickerSubtitleText.visible ? listPickerSubtitleText.bottom : listPickerHeading.bottom
              anchors.topMargin: root.contentSpacing
              height: Math.max(Style.space(38), Style.font.title + Style.space(16))
              color: Util.alpha(root.foreground, 0.035)
              border.width: Style.normalBorderWidth
              border.color: root.border
              radius: Math.min(height / 2, root.innerRadius)

              TextInput {
                id: listPickerSearch
                objectName: "listPickerSearch"
                anchors.fill: parent
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(10)
                onTextEdited: root.listPickerQuery = text
                color: root.foreground
                selectionColor: root.selectedBackground
                selectedTextColor: root.selectedText
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                maximumLength: 256
                verticalAlignment: TextInput.AlignVCenter
                selectByMouse: true
                clip: true
                activeFocusOnTab: false
                Keys.priority: Keys.BeforeItem
                Keys.onPressed: function(event) {
                  var mods = event.modifiers & ~Qt.KeypadModifier
                  var ctrlOnly = mods === Qt.ControlModifier
                  var shiftOnly = mods === Qt.ShiftModifier
                  var noMods = mods === Qt.NoModifier
                  var overview = root.listPickerMode === "lists"
                  if (event.key === Qt.Key_Escape || root.pickerCloseShortcut(event)) {
                    root.dismissListPicker()
                  } else if (overview && mods === Qt.AltModifier
                      && [Qt.Key_Up, Qt.Key_Down, Qt.Key_K, Qt.Key_J].indexOf(event.key) >= 0) {
                    root.moveOverviewList(event.key === Qt.Key_Up || event.key === Qt.Key_K ? -1 : 1)
                  } else if (overview && noMods && (event.key === Qt.Key_F2 || event.key === Qt.Key_Delete)) {
                    root.manageOverviewList(event.key === Qt.Key_Delete)
                  } else if (event.key === Qt.Key_Up || (ctrlOnly && event.key === Qt.Key_K)) {
                    root.selectListPickerRow(-1)
                  } else if (event.key === Qt.Key_Down || (ctrlOnly && event.key === Qt.Key_J)) {
                    root.selectListPickerRow(1)
                  } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && (noMods || shiftOnly)) {
                    root.activateListPicker(shiftOnly && root.listPickerMode === "save")
                  } else if (event.key !== Qt.Key_Tab && event.key !== Qt.Key_Backtab) {
                    event.accepted = false
                    return
                  }
                  event.accepted = true
                }
              }

              Text {
                anchors.fill: listPickerSearch
                visible: listPickerSearch.text.length === 0
                text: root.listPickerMode === "lists" ? "Find list…" : root.listPickerMode === "rename"
                  ? "List name…"
                  : root.listPickerMode === "create" || !root.hasLists
                    ? "New list name…"
                    : "Find or create list…"
                textFormat: Text.PlainText
                color: root.foreground
                opacity: 0.5
                font: listPickerSearch.font
                verticalAlignment: Text.AlignVCenter
              }
            }

            ListView {
              id: listPickerList
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.rightMargin: listPickerScrollIndicator.visible ? Style.space(9) : 0
              anchors.top: listPickerSearchFrame.bottom
              anchors.topMargin: root.contentSpacing
              anchors.bottom: overviewHint.visible ? overviewHint.top : parent.bottom
              anchors.bottomMargin: overviewHint.visible ? Style.space(4) : 0
              model: root.listPickerDisplayRows
              currentIndex: root.listPickerSelectedIndex
              clip: true
              boundsBehavior: Flickable.StopAtBounds

              Controls.ScrollIndicator.vertical: Controls.ScrollIndicator {
                id: listPickerScrollIndicator
                parent: listPickerList.parent
                anchors.top: listPickerList.top
                anchors.bottom: listPickerList.bottom
                anchors.right: parent.right
                width: Style.space(3)
                padding: 0
                visible: listPickerList.height > 0 && listPickerList.contentHeight > listPickerList.height
                contentItem: Rectangle {
                  implicitWidth: Style.space(3)
                  implicitHeight: Style.space(12)
                  radius: width / 2
                  color: Util.alpha(root.foreground, 0.55)
                }
              }

              delegate: BorderSurface {
                id: pickerRow
                required property int index
                required property var modelData
                readonly property bool hasCursor: root.listPickerSelectedIndex === pickerRow.index
                readonly property bool hot: pickerRowMouse.containsMouse || hasCursor
                width: ListView.view.width
                height: listPickerCard.rowItemHeight
                radius: Math.min(height / 2, root.innerRadius)
                color: pickerRowMouse.pressed
                  ? Style.pressedFillFor(root.foreground, root.selectedText)
                  : hot ? Style.hoverFillFor(root.foreground, root.selectedText) : "transparent"
                borderSpec: hot
                  ? Border.controlSpec("hover-cursor", root.foreground, root.selectedText)
                  : Border.none()

                Item {
                  anchors.fill: parent
                  anchors.leftMargin: Style.space(10)
                  anchors.rightMargin: Style.space(10)

                  Item {
                    id: pickerCheckSlot
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    width: Style.font.caption + Style.space(4)
                    height: parent.height

                    HugeIcon {
                      anchors.centerIn: parent
                      width: Style.font.caption + Style.space(2)
                      height: width
                      visible: pickerRow.modelData.kind !== "list" || pickerRow.modelData.checked === true
                      name: pickerRow.modelData.kind !== "list" ? "add" : "check"
                      color: root.foreground
                    }
                  }

                  Text {
                    id: pickerRowCount
                    visible: pickerRow.modelData.kind === "list"
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: visible ? String(pickerRow.modelData.count) : ""
                    textFormat: Text.PlainText
                    color: root.foreground
                    opacity: 0.5
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.caption
                  }

                  Text {
                    anchors.left: pickerCheckSlot.right
                    anchors.leftMargin: Style.space(8)
                    anchors.right: pickerRowCount.visible ? pickerRowCount.left : parent.right
                    anchors.rightMargin: pickerRowCount.visible ? Style.space(8) : 0
                    anchors.verticalCenter: parent.verticalCenter
                    text: pickerRow.modelData.label
                    textFormat: Text.PlainText
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.caption
                    elide: Text.ElideRight
                  }
                }

                MouseArea {
                  id: pickerRowMouse
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  // Hover only paints the row, as in Actions; the keyboard highlight moves on click.
                  onClicked: function(mouse) {
                    root.listPickerSelectedIndex = pickerRow.index
                    var shift = (mouse.modifiers & Qt.ShiftModifier) !== 0
                    root.activateListPicker(shift && root.listPickerMode === "save")
                  }
                }
              }
            }

            Text {
              id: overviewHint
              visible: root.listPickerMode === "lists"
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.bottom: parent.bottom
              text: "Enter open · Alt+↑↓ move · F2 rename · Del delete"
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
            }

            Text {
              anchors.centerIn: listPickerList
              visible: root.listPickerDisplayRows.length === 0
              text: root.listPickerMode === "rename"
                ? "Enter saves  ·  Esc cancels"
                : root.listPickerMode === "create"
                  ? "Type a name, then press Enter"
                  : "Type a name to create your first list"
              textFormat: Text.PlainText
              color: root.foreground
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
          }
        }
      }
    }
  }
}
