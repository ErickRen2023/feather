use crate::i18n::tr;
use tauri::menu::{Menu, MenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let command =
        |id: &str, label: &str, key: &str| MenuItem::with_id(app, id, label, true, Some(key));
    let main = SubmenuBuilder::new(app, "Feather")
        .about_with_text(tr("menu.about"), None)
        .separator()
        .text("settings", tr("menu.settings"))
        .text("cli", tr("menu.cli"))
        .separator()
        .services_with_text(tr("menu.services"))
        .separator()
        .hide_with_text(tr("menu.hide"))
        .hide_others_with_text(tr("menu.hideOthers"))
        .show_all_with_text(tr("menu.show"))
        .separator()
        .item(&command("quit", tr("menu.quit"), "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, tr("file.file"))
        .text("new", tr("menu.new"))
        .text("open", tr("file.openProjectDialog"))
        .text("file", tr("file.openDialog"))
        .separator()
        .text("save", tr("file.save"))
        .text("save-all", tr("file.saveAll"))
        .text("git", tr("menu.git"))
        .separator()
        .text("close", tr("tab.close"))
        .build()?;
    let edit = SubmenuBuilder::new(app, tr("menu.edit"))
        .undo_with_text(tr("edit.undo"))
        .redo_with_text(tr("edit.redo"))
        .separator()
        .cut_with_text(tr("edit.cut"))
        .copy_with_text(tr("edit.copy"))
        .paste_with_text(tr("edit.paste"))
        .select_all_with_text(tr("edit.selectAll"))
        .separator()
        .text("copyReference", tr("copy.reference"))
        .text("copyAbsolute", tr("copy.absoluteLocation"))
        .separator()
        .text("format", tr("format.code"))
        .build()?;
    let navigate = SubmenuBuilder::new(app, tr("menu.navigate"))
        .text("finder", tr("menu.find"))
        .text("definition", tr("nav.definition"))
        .text("references", tr("nav.findReferences"))
        .text("related", tr("menu.related"))
        .text("lastEdit", tr("nav.lastEdit"))
        .separator()
        .text("back", tr("nav.back"))
        .text("forward", tr("nav.forward"))
        .separator()
        .text("bookmark", tr("bookmark.action"))
        .text("bookmarkList", tr("menu.bookmark"))
        .text("prevBookmark", tr("bookmark.previous"))
        .text("nextBookmark", tr("bookmark.next"))
        .build()?;
    let window = SubmenuBuilder::new(app, tr("menu.window"))
        .minimize_with_text(tr("menu.minimize"))
        .maximize_with_text(tr("menu.zoom"))
        .fullscreen_with_text(tr("menu.fullscreen"))
        .build()?;
    Menu::with_items(app, &[&main, &file, &edit, &navigate, &window])
}
