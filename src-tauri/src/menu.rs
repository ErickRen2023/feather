use tauri::menu::{Menu, MenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let command =
        |id: &str, label: &str, key: &str| MenuItem::with_id(app, id, label, true, Some(key));
    let main = SubmenuBuilder::new(app, "Feather")
        .about_with_text("关于 Feather", None)
        .separator()
        .text("settings", "编辑器设置…")
        .separator()
        .services_with_text("服务")
        .separator()
        .hide_with_text("隐藏 Feather")
        .hide_others_with_text("隐藏其他应用")
        .show_all_with_text("全部显示")
        .separator()
        .item(&command("quit", "退出 Feather", "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, "文件")
        .text("new", "新建文件…")
        .text("open", "打开项目…")
        .text("file", "打开文件…")
        .separator()
        .text("save", "保存")
        .text("save-all", "全部保存")
        .text("git", "Git 更改与提交…")
        .separator()
        .text("close", "关闭标签页")
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .separator()
        .text("copyReference", "复制引用")
        .text("copyLine", "复制行位置")
        .build()?;
    let navigate = SubmenuBuilder::new(app, "导航")
        .text("finder", "快速查找…")
        .text("definition", "跳转到定义")
        .text("references", "查找引用")
        .text("related", "跳转到相关代码…")
        .text("lastEdit", "返回上次编辑位置")
        .separator()
        .text("back", "返回")
        .text("forward", "前进")
        .separator()
        .text("bookmark", "切换书签")
        .text("bookmarkList", "快速跳转书签…")
        .text("prevBookmark", "上一个书签")
        .text("nextBookmark", "下一个书签")
        .build()?;
    let window = SubmenuBuilder::new(app, "窗口")
        .minimize_with_text("最小化")
        .maximize_with_text("缩放")
        .fullscreen_with_text("切换全屏")
        .build()?;
    Menu::with_items(app, &[&main, &file, &edit, &navigate, &window])
}
