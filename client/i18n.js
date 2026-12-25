// English and Simplified Chinese. English text is the key: t("Join round") returns it unchanged in
// English and the dictionary entry in Chinese. {name} placeholders are filled from params.

export const LANGUAGES = { en: "English", zh: "简体中文" };
const STORE_KEY = "golfer.language";

function initialLanguage() {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved in LANGUAGES) return saved;
  } catch {
    // Storage can be blocked; fall back to the browser's language.
  }
  return navigator.language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

let current = initialLanguage();

export const language = () => current;
export const locale = () => (current === "zh" ? "zh-CN" : "en-US");

export function t(text, params = {}) {
  const template = current === "zh" ? ZH[text] ?? text : text;
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in params ? String(params[key]) : match));
}

// Picks the singular or plural English template by n; Chinese uses one form for both.
export const plural = (n, one, many, params = {}) => t(n === 1 ? one : many, { n, ...params });

// "Maya, Alex and Sam" / "Maya、Alex和Sam"
export const joinNames = (names) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

// ---- Static page text ----
// The page's built-in text and labels are recorded once (in English) and swapped on each change.
const staticText = [];
const LABELS = ["placeholder", "aria-label", "title"];

export function collectStaticText(root = document) {
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      // Text can wrap across lines in the HTML; compare with single spaces.
      const english = node.data.replace(/\s+/g, " ").trim();
      if (english && english in ZH) {
        staticText.push({ node, english, before: /^\s*/.exec(node.data)[0], after: /\s*$/.exec(node.data)[0] });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (["SCRIPT", "STYLE"].includes(node.tagName)) return;
      for (const name of LABELS) {
        const english = node.getAttribute(name)?.replace(/\s+/g, " ").trim();
        if (english && english in ZH) staticText.push({ node, english, attribute: name });
      }
      if (node.tagName === "META" && node.name === "description") {
        staticText.push({ node, english: node.content, attribute: "content" });
      }
      if (node.tagName === "TEMPLATE") visit(node.content);
    }
    for (const child of node.childNodes) visit(child);
  };
  visit(root.documentElement ?? root);
}

function applyStaticText() {
  for (const { node, english, before, after, attribute } of staticText) {
    if (attribute) node.setAttribute(attribute, t(english));
    else node.data = before + t(english) + after;
  }
  document.documentElement.lang = current === "zh" ? "zh-CN" : "en";
}

export function setLanguage(next) {
  if (!(next in LANGUAGES)) return;
  current = next;
  try {
    localStorage.setItem(STORE_KEY, next);
  } catch {
    // The choice still applies to this visit.
  }
  applyStaticText();
}

export function startTranslation() {
  collectStaticText(document);
  applyStaticText();
}

// ---- Messages from the server ----
const FIELDS = {
  course: "球场", date: "日期", time: "开球时间", holes: "洞数", spots: "名额", note: "备注", strokes: "杆数",
  email: "邮箱", password: "密码", name: "名字", location: "所在地", skill: "水平", bio: "简介", bag: "球包",
  body: "消息", current: "当前密码", lat: "地图位置", lng: "地图位置",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = { Sun: "日", Mon: "一", Tue: "二", Wed: "三", Thu: "四", Fri: "五", Sat: "六" };

// "Tue, Dec 29 at 7:30 PM ET, 18 holes" (from round notices) → "12月29日周二 美东 19:30，18 洞"
function roundSummary(text) {
  const parts = /^(\w{3}), (\w{3}) (\d{1,2}) at (\d{1,2}):(\d\d) (AM|PM) ET, (9|18) holes$/.exec(text);
  if (!parts) return text;
  const [, weekday, month, day, hour, minute, half, holes] = parts;
  const hour24 = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
  return (MONTHS.indexOf(month) + 1) + "月" + day + "日周" + WEEKDAYS[weekday] + " 美东 " +
    hour24 + ":" + minute + "，" + holes + " 洞";
}

const SERVER_PATTERNS = [
  [/^(\d+) players have joined, so keep at least \d+ open spots\.$/, (m, n) => "已有 " + n + " 位球友加入，开放名额至少要保留 " + n + " 个。"],
  [/^Check the (\w+) field\.$/, (m, field) => "请检查「" + (FIELDS[field] ?? field) + "」。"],
  [/^A bag can hold up to (\d+) clubs\.$/, (m, n) => "球包最多可放 " + n + " 支球杆。"],
  [/^Use at least (\d+) characters for your password\.$/, (m, n) => "密码至少需要 " + n + " 个字符。"],
  [/^Use at least (\d+) characters for the new password\.$/, (m, n) => "新密码至少需要 " + n + " 个字符。"],
  [/^Until (.+) replies, you can send only one message\.$/, (m, name) => "在 " + name + " 回复之前，你只能发送一条消息。"],
  [/^Round canceled: (.+) on (.+) was canceled by the host\.$/, (m, course, when) =>
    "球局已取消：发起人取消了 " + course + " 的球局（" + roundSummary(when) + "）。"],
  [/^Round canceled: (.+) on (.+) was canceled because the host deleted their account\.$/, (m, course, when) =>
    "球局已取消：发起人已删除账号，" + course + " 的球局（" + roundSummary(when) + "）已取消。"],
  [/^Round canceled: (.+) on (.+) was canceled\.$/, (m, course, when) =>
    "球局已取消：" + course + " 的球局（" + roundSummary(when) + "）已取消。"],
  [/^Round canceled: (.+) on (.+) was removed by Golfer\.$/, (m, course, when) =>
    "球局已取消：" + course + " 的球局（" + roundSummary(when) + "）已被 Golfer 移除。"],
  [/^Round update: (.+) is now (.+)\.$/, (m, course, when) => "球局更新：" + course + " 的球局改为 " + roundSummary(when) + "。"],
];

// Errors and round notices arrive in English; this shows them in the chosen language.
export function translateServer(message) {
  if (current === "en" || typeof message !== "string") return message;
  if (message in ZH) return ZH[message];
  for (const [pattern, replace] of SERVER_PATTERNS) {
    if (pattern.test(message)) return message.replace(pattern, replace);
  }
  return message;
}

const ZH = {
  // Navigation and page titles
  "Main navigation": "主导航",
  "Menu": "菜单",
  "Menu, {n} unread messages": "菜单，{n} 条未读消息",
  "Close menu": "关闭菜单",
  "Golfer home": "Golfer 首页",
  "Discover": "发现",
  "Courses and rounds near you": "你附近的球场和球局",
  "My rounds": "我的球局",
  "Upcoming and played rounds": "即将开始和已打完的球局",
  "Messages": "消息",
  "Chat with other golfers": "和其他球友聊天",
  "My profile": "我的资料",
  "Scores, bag and photos": "成绩、球包和照片",
  "Settings": "设置",
  "Account, location and sign out": "账号、位置和退出登录",
  "+ Post a round": "+ 发布球局",
  "Post a round": "发布球局",
  "Golfer · Find golf partners near you": "Golfer · 寻找附近的球友",
  "My rounds · Golfer": "我的球局 · Golfer",
  "Messages · Golfer": "消息 · Golfer",
  "My profile · Golfer": "我的资料 · Golfer",
  "Settings · Golfer": "设置 · Golfer",
  "Find nearby golf rounds and track your own scores with Golfer.": "用 Golfer 寻找附近的球局，记录自己的成绩。",
  "Sign in": "登录",
  "Sign out": "退出登录",
  "Settings for {name}": "{name} 的设置",
  "View your profile": "查看你的资料",

  // Home map
  "GREATER BOSTON, MA": "大波士顿, MA",
  "Who's playing near you?": "附近谁在打球？",
  "See all rounds ↓": "查看全部球局 ↓",
  "Map of golf courses near you": "你附近的球场地图",
  "Loading the map…": "正在加载地图…",
  "Allow location access to see yourself on the map.": "允许位置权限即可在地图上看到自己。",
  "Finding golf courses…": "正在查找球场…",
  "↻ Search this area": "↻ 搜索这个区域",
  "Sign in to see courses here": "登录后查看这里的球场",
  "Zoom in to find courses": "放大地图以查找球场",
  "Finding golf courses in this area…": "正在查找这个区域的球场…",
  "Tap a course to see its rounds. Dark pins have rounds posted.": "点击球场查看球局。深色图钉表示已有人发布球局。",
  "Courses here didn't load. Tap Search this area to try again.": "这里的球场没有加载出来。点击「搜索这个区域」重试。",
  "Sign in to see golf courses in new areas.": "登录后可查看新区域的球场。",
  "No golf courses found here. Drag the map to look around.": "这里没有找到球场。拖动地图看看别处。",
  "Courses here didn't load. The course database is busy; tap Search this area to try again.":
    "这里的球场没有加载出来。球场数据库正忙，请点击「搜索这个区域」重试。",
  "The map could not load. All rounds are listed below.": "地图无法加载。所有球局都列在下方。",
  "You are here": "你在这里",
  "Your location": "你的位置",
  "Center on my location": "回到我的位置",
  "no rounds posted": "还没有球局",
  "Rounds at this course": "这个球场的球局",
  "No one has posted a round here yet.": "还没有人在这里发布球局。",
  "Post a round here": "在这里发布球局",
  "{n} round posted": "已发布 {n} 场球局",
  "{n} rounds posted": "已发布 {n} 场球局",
  "No rounds yet": "还没有球局",
  "{miles} mi from you": "距你 {miles} 英里",

  // Nearby rounds
  "Nearby rounds": "附近的球局",
  "Find an open spot near you.": "在你附近找个空位。",
  "Find an open spot around {place}.": "在 {place} 一带找个空位。",
  "Refresh": "刷新",
  "Holes": "洞数",
  "Any holes": "不限洞数",
  "9 holes": "9 洞",
  "18 holes": "18 洞",
  "{n} holes": "{n} 洞",
  "Distance": "距离",
  "Any distance": "不限距离",
  "Within 5 miles": "5 英里内",
  "Within 10 miles": "10 英里内",
  "Within 25 miles": "25 英里内",
  "Within 50 miles": "50 英里内",
  "Loading rounds…": "正在加载球局…",
  "{n} round found": "找到 {n} 场球局",
  "{n} rounds found": "找到 {n} 场球局",
  "Finding your location…": "正在获取你的位置…",
  "Allow location access to filter by distance.": "允许位置权限后可按距离筛选。",
  "Could not refresh rounds. Try again.": "无法刷新球局，请重试。",
  "No rounds match these filters.": "没有符合筛选条件的球局。",
  "No upcoming rounds yet. Post a round to get started.": "还没有即将开始的球局。发布一场开始吧。",
  "{n} spot left": "剩 {n} 个名额",
  "{n} spots left": "剩 {n} 个名额",
  "Full": "已满",
  "{time} ET": "美东 {time}",
  "{miles} mi away": "距你 {miles} 英里",
  "Hosted by you": "由你发起",
  "Hosted by {name}": "发起人：{name}",
  "Your post": "你的球局",
  "Join round": "加入球局",
  "Leave round": "退出球局",
  "{action} at {course}": "{action}：{course}",
  "You joined this round.": "你已加入这场球局。",
  "You left this round.": "你已退出这场球局。",
  "View details for {course}": "查看 {course} 的详情",

  // My rounds
  "Rounds you're hosting or joined, and the ones you've played.": "你发起或加入的球局，以及已经打完的球局。",
  "Sign in to see your rounds.": "登录后查看你的球局。",
  "Upcoming": "即将开始",
  "Played": "已打完",
  "Hosted": "我发起的",
  "{n} round": "{n} 场",
  "{n} rounds": "{n} 场",
  "You have no upcoming rounds.": "你还没有即将开始的球局。",
  "Find a round": "找球局",
  "Rounds move here after their tee time, so you can log your score.": "球局过了开球时间就会移到这里，方便你记录成绩。",
  "Show more": "显示更多",
  "Just you": "只有你",
  "with {names}": "与 {names} 同组",
  "You shot {n}": "你打了 {n} 杆",
  "Log score": "记录成绩",
  "Edit your score of {n} at {course}": "编辑你在 {course} 的成绩（{n} 杆）",
  "Log your score at {course}": "记录你在 {course} 的成绩",
  "How did it go at {course} on {day}?": "{day}在 {course} 打得怎么样？",
  "Dismiss reminder": "关闭提醒",
  "{n} round on Golfer": "在 Golfer 打过 {n} 场",
  "{n} rounds on Golfer": "在 Golfer 打过 {n} 场",

  // Round window
  "Close": "关闭",
  "Course location": "球场位置",
  "Map location isn't available for this course.": "这个球场暂时没有地图位置。",
  "Players": "球友",
  "Sign in to see who's playing.": "登录后查看谁在打球。",
  "Message host": "给发起人发消息",
  "Message {name}": "给 {name} 发消息",
  "You're hosting this round.": "你是这场球局的发起人。",
  "Edit round": "编辑球局",
  "Cancel round": "取消球局",
  "Keep round": "保留球局",
  "Round is full": "球局已满",
  "Played on {day}": "打球日期：{day}",
  "How did it go?": "打得怎么样？",
  "Edit score": "编辑成绩",
  "Host": "发起人",
  "{name} (you)": "{name}（你）",
  "View {name}'s profile": "查看 {name} 的资料",
  "Could not load this round. Try again.": "无法加载这场球局，请重试。",
  "Round updated.": "球局已更新。",
  "Cancel this round? The player who joined will get a message.": "确定取消这场球局吗？已加入的球友会收到通知。",
  "Cancel this round? The {n} players who joined will get a message.": "确定取消这场球局吗？已加入的 {n} 位球友会收到通知。",
  "Cancel this round? No one has joined yet.": "确定取消这场球局吗？目前还没有人加入。",
  "This can't be undone.": "此操作无法撤销。",
  "Round canceled.": "球局已取消。",
  "‹ Back to round": "‹ 返回球局",
  "Round date": "球局日期",
  "Tee time (Eastern)": "开球时间（美东）",
  "Open spots": "开放名额",
  "Notes": "备注",
  "Players who joined get a message if the date, time or holes change.": "如果日期、时间或洞数有变，已加入的球友会收到通知。",
  "Save changes": "保存修改",

  // Golfer profile view
  "9-hole avg": "9 洞平均",
  "18-hole avg": "18 洞平均",
  "Rounds logged": "已记录场次",
  "Recent games": "最近成绩",
  "No games logged yet.": "还没有记录成绩。",
  "No clubs added yet.": "还没有添加球杆。",
  "No bio yet.": "还没有简介。",
  "Could not load this golfer. Try again.": "无法加载这位球友的资料，请重试。",
  "Beginner": "新手",
  "Intermediate": "中级",
  "Advanced": "高级",

  // Compose and messages
  "Message": "消息",
  "Write a message": "写一条消息",
  "Send message": "发送消息",
  "Send": "发送",
  "Open Messages": "打开消息",
  "Hi {name}, is there still room in your round?": "你好 {name}，你的球局还有名额吗？",
  "About {course} · {when}": "关于 {course} · {when}",
  "You messaged {name}.": "你已给 {name} 发了消息。",
  "Until {name} replies, you can send only one message.": "在 {name} 回复之前，你只能发送一条消息。",
  "Message sent.": "消息已发送。",
  "Could not send. Try again.": "发送失败，请重试。",
  "Chat with golfers about rounds.": "和球友聊聊球局。",
  "Sign in to see your messages.": "登录后查看你的消息。",
  "Conversations": "对话",
  "No messages yet. Open a round and message its host to start a conversation.": "还没有消息。打开一场球局，给发起人发消息就能开始对话。",
  "Choose a conversation.": "选择一个对话。",
  "Back to conversations": "返回对话列表",
  "You: {text}": "你：{text}",
  "{n} unread": "{n} 条未读",

  // Profile, scores and bag
  "Your golf info and scores.": "你的高尔夫信息和成绩。",
  "Sign in to create your golfer profile and track your scores.": "登录后创建你的球友资料并记录成绩。",
  "Change cover": "更换封面",
  "Change photo": "更换头像",
  "Change profile photo": "更换头像",
  "Remove": "移除",
  "Edit profile": "编辑资料",
  "Scoring averages": "平均成绩",
  "9-hole average": "9 洞平均",
  "18-hole average": "18 洞平均",
  "Log your first round to start tracking.": "记录第一场成绩，开始追踪吧。",
  "+ Log a round": "+ 记录一场",
  "Log a round": "记录一场",
  "Log your score": "记录你的成绩",
  "Edit": "编辑",
  "Edit score at {course}": "编辑在 {course} 的成绩",
  "{n} strokes": "{n} 杆",
  "Best: {n} strokes ({holes} holes)": "最佳：{n} 杆（{holes} 洞）",
  "{n} club of {max}": "{n}/{max} 支球杆",
  "{n} clubs of {max}": "{n}/{max} 支球杆",
  "{n} of {max} clubs": "{n}/{max} 支球杆",
  "remove {n}": "需移除 {n} 支",
  "Driver": "一号木",
  "Top 5 most played courses": "最常打的 5 个球场",
  "Log a round to start your course ranking.": "记录一场成绩，开始你的球场排行。",
  "What's in the bag": "球包里有什么",
  "Edit bag": "编辑球包",
  "Add the clubs you carry so playing partners can see your setup.": "添加你常带的球杆，让球友了解你的配置。",
  "Woods": "木杆",
  "Hybrids": "铁木杆",
  "Irons": "铁杆",
  "Wedges": "挖起杆",
  "Putter": "推杆",
  "Brand not set": "未填写品牌",
  "Irons in the set": "套杆中的铁杆",
  "(one set)": "（一套）",
  "+ Add wood": "+ 添加木杆",
  "+ Add hybrid": "+ 添加铁木杆",
  "+ Add wedge": "+ 添加挖起杆",
  "Brand": "品牌",
  "Model": "型号",
  "Loft": "杆面角",
  "Club": "球杆",
  "Remove club": "移除球杆",
  "e.g. Titleist": "例如 Titleist",
  "e.g. T150": "例如 T150",
  "e.g. Odyssey": "例如 Odyssey",
  "e.g. White Hot OG #7": "例如 White Hot OG #7",
  "Save bag": "保存球包",
  "Bag saved.": "球包已保存。",
  "Profile": "资料",
  "Display name": "显示名称",
  "Location": "所在地",
  "Skill level": "水平",
  "Bio": "简介",
  "Save profile": "保存资料",
  "Profile saved.": "资料已保存。",
  "Course": "球场",
  "Date played": "打球日期",
  "Total strokes": "总杆数",
  "Save score": "保存成绩",
  "Score logged.": "成绩已记录。",
  "Score updated.": "成绩已更新。",
  "Score deleted.": "成绩已删除。",
  "Delete this score": "删除这条成绩",
  "Delete this score? This can't be undone.": "确定删除这条成绩吗？此操作无法撤销。",
  "Delete score": "删除成绩",
  "Keep": "保留",
  "Photo updated.": "头像已更新。",
  "Cover updated.": "封面已更新。",
  "Couldn't read that image. Try a JPEG or PNG.": "无法读取这张图片，请换一张 JPEG 或 PNG。",
  "Could not upload. Try again.": "上传失败，请重试。",
  "Could not remove. Try again.": "移除失败，请重试。",

  // Post a round
  "Map of nearby golf courses": "附近球场地图",
  "Pick a pin on the map or type a name": "在地图上点选图钉或输入球场名",
  "Who would enjoy joining this round?": "什么样的球友适合加入这场球局？",
  "Publish round": "发布球局",
  "Round posted.": "球局已发布。",
  "Finding golf courses nearby…": "正在查找附近的球场…",
  "Selected {name}.": "已选择 {name}。",
  "Choose {name}": "选择 {name}",
  "Tap a pin to choose that course. Drag the map to see more.": "点击图钉选择球场，拖动地图查看更多。",
  "No golf courses found here. Drag the map or type the course name.": "这里没有找到球场。拖动地图或直接输入球场名。",
  "Part of this area didn't load; drag the map a little to try again.": "这个区域有一部分没有加载出来，稍微拖动地图重试。",
  "Could not load nearby courses. Type the course name instead.": "无法加载附近的球场，请直接输入球场名。",
  "The map could not load. Type the course name instead.": "地图无法加载，请直接输入球场名。",
  "Showing Boston. Allow location access to center the map on you.": "当前显示波士顿。允许位置权限后地图会以你为中心。",

  // Sign in
  "Create an account": "创建账号",
  "Create account": "创建账号",
  "Already have an account? Sign in": "已有账号？登录",
  "Email": "邮箱",
  "Password": "密码",
  "Use at least {n} characters.": "至少 {n} 个字符。",
  "Account created.": "账号已创建。",
  "Signed in.": "已登录。",
  "Signed out.": "已退出登录。",
  "Could not sign out. Try again.": "退出登录失败，请重试。",
  "Could not reach the server. Try again.": "无法连接服务器，请重试。",

  // Settings
  "Manage your account.": "管理你的账号。",
  "Sign in to manage your account.": "登录后管理你的账号。",
  "Account": "账号",
  "Name, location, skill level, bio and photos.": "名字、所在地、水平、简介和照片。",
  "The clubs other golfers see on your profile.": "其他球友在你资料上看到的球杆。",
  "View profile": "查看资料",
  "Changing your password signs you out on your other devices.": "修改密码后，你的其他设备会退出登录。",
  "Current password": "当前密码",
  "New password": "新密码",
  "Confirm new password": "确认新密码",
  "Change password": "修改密码",
  "Password changed. Your other devices were signed out.": "密码已修改，其他设备已退出登录。",
  "Enter your current password.": "请输入当前密码。",
  "Use at least {n} characters for the new password.": "新密码至少需要 {n} 个字符。",
  "The new passwords don't match.": "两次输入的新密码不一致。",
  "Location access": "位置权限",
  "Use my location": "使用我的位置",
  "On": "已开启",
  "Blocked": "已阻止",
  "Not set": "未设置",
  "Used to center the map on you, name your town and filter rounds by distance. Your exact position stays in your browser.":
    "用于让地图以你为中心、显示你所在的城镇并按距离筛选球局。你的精确位置只保存在浏览器里。",
  "Your browser blocks location for this site. Allow it in the browser's site settings to see nearby rounds.":
    "你的浏览器阻止了本站获取位置。请在浏览器的网站设置中允许，才能查看附近的球局。",
  "Allow location to center the map on you and filter rounds by distance.": "允许位置权限后，地图会以你为中心，并可按距离筛选球局。",
  "Sign out of Golfer": "退出 Golfer",
  "You can sign back in any time with your email.": "你可以随时用邮箱重新登录。",
  "Language": "语言",
  "Display language": "显示语言",
  "Choose the language for menus, buttons and messages from Golfer.": "选择菜单、按钮和 Golfer 提示信息使用的语言。",

  // Date picker
  "Choose a date": "选择日期",
  "Previous month": "上个月",
  "Next month": "下个月",
  "Today": "今天",

  // Server messages
  "Pick a tee time that hasn't passed yet.": "请选择一个还没过的开球时间。",
  "Too many sign-in attempts. Try again shortly.": "登录尝试次数过多，请稍后再试。",
  "Too many sign-in attempts. Try again in a minute.": "登录尝试次数过多，请一分钟后再试。",
  "This round is no longer available.": "这场球局已不存在。",
  "You already host this round.": "你已经是这场球局的发起人。",
  "This round is full.": "这场球局已满。",
  "Page not found.": "页面不存在。",
  "Request origin is not allowed.": "不允许来自此来源的请求。",
  "An account already uses this email.": "这个邮箱已经注册过账号。",
  "Email or password is incorrect.": "邮箱或密码不正确。",
  "This golfer could not be found.": "找不到这位球友。",
  "Check the map location.": "请检查地图位置。",
  "Send JSON for this request.": "请求格式不正确。",
  "Sign in to continue.": "请先登录。",
  "Your current password is incorrect.": "当前密码不正确。",
  "This score could not be found.": "找不到这条成绩。",
  "That photo is too large. Choose one under 1.5 MB.": "照片太大了，请选择小于 1.5 MB 的照片。",
  "Request body is too large.": "请求内容太大。",
  "Check the round.": "请检查球局。",
  "Choose a JPEG, PNG or WebP photo.": "请选择 JPEG、PNG 或 WebP 格式的照片。",
  "This round could not be found.": "找不到这场球局。",
  "Check the total strokes.": "请检查总杆数。",
  "You already logged a score for this round.": "你已经为这场球局记录过成绩。",
  "Endpoint not found.": "接口不存在。",
  "Send a valid JSON object.": "请求格式不正确。",
  "Photo not found.": "找不到照片。",
  "Choose a new password that's different from your current one.": "新密码不能和当前密码相同。",
  "You can't message yourself.": "不能给自己发消息。",
  "Write a message of up to 1,000 characters.": "消息最多 1,000 个字符。",
  "Only the host can change this round.": "只有发起人可以修改这场球局。",
  "Something went wrong. Try again.": "出了点问题，请重试。",
  // Report, block and delete account
  "Blocked golfers": "已屏蔽的球友",
  "Blocked golfers can't see your rounds or message you, and you won't see theirs. They aren't told.": "被屏蔽的球友看不到你的球局，也不能给你发消息；你也看不到他们的。对方不会收到通知。",
  "You haven't blocked anyone.": "你还没有屏蔽任何人。",
  "Delete account": "删除账号",
  "Delete your Golfer account": "删除你的 Golfer 账号",
  "Removes your profile, photos, scores and messages, and cancels the rounds you're hosting. This can't be undone.": "将删除你的资料、照片、成绩和消息，并取消你发起的球局。此操作无法撤销。",
  "Enter your password to delete your account for good. Players in rounds you're hosting will get a message that the round was canceled.": "输入密码以永久删除账号。你发起的球局里的球友会收到球局取消的消息。",
  "Delete my account": "删除我的账号",
  "Keep my account": "保留账号",
  "Report": "举报",
  "Block": "屏蔽",
  "Report this round": "举报这个球局",
  "You blocked this golfer. They can't see your rounds or message you, and you won't see theirs.": "你已屏蔽这位球友。对方看不到你的球局，也不能给你发消息；你也看不到对方的。",
  "What's wrong?": "出了什么问题？",
  "Spam or advertising": "垃圾信息或广告",
  "Harassment or hate": "骚扰或仇恨言论",
  "Inappropriate photos or words": "不当的照片或言语",
  "Fake profile or round": "虚假资料或球局",
  "Something else": "其他问题",
  "Details (optional)": "详细说明（选填）",
  "What happened?": "发生了什么？",
  "Send report": "提交举报",
  "They won't see your rounds or be able to message you, and you won't see theirs. They're taken out of your upcoming rounds, and you out of theirs. They aren't told.": "对方将看不到你的球局，也不能给你发消息；你也看不到对方的。对方会被移出你即将进行的球局，你也会退出对方的球局。对方不会收到通知。",
  "Unblock": "取消屏蔽",
  "Unblock {name}": "取消屏蔽 {name}",
  "Enter your password.": "请输入密码。",
  "Your account was deleted.": "你的账号已删除。",
  "Deleted golfer": "已注销的球友",
  "Report {name}": "举报 {name}",
  "About their round at {course}.": "关于对方在 {course} 的球局。",
  "Your recent messages with {name} are included, so we can review them.": "举报会附上你和 {name} 最近的消息，方便我们审核。",
  "About their profile.": "关于对方的个人资料。",
  "Also block {name}": "同时屏蔽 {name}",
  "Block {name}?": "屏蔽 {name}？",
  "{name} is unblocked.": "已取消屏蔽 {name}。",
  "Thanks for reporting. We review every report within 24 hours.": "感谢举报。我们会在 24 小时内审核每一条举报。",
  "{name} is blocked.": "已屏蔽 {name}。",
  "You can't block yourself.": "你不能屏蔽自己。",
  "Check the golfer.": "请检查球友信息。",
  "Choose a reason for the report.": "请选择举报原因。",
  "Keep the details to 500 characters or fewer.": "详细说明请控制在 500 字以内。",
  "You can't report yourself.": "你不能举报自己。",
  "You've sent a lot of reports today. Try again tomorrow.": "你今天提交的举报太多了，请明天再试。",
  "There are no messages to report.": "没有可以举报的消息。",
  "This conversation isn't available.": "此对话不可用。",
  "You can't message this golfer.": "你无法给这位球友发消息。",
  "This account has been suspended for breaking Golfer's rules.": "此账号因违反 Golfer 规则已被停用。",
  "Your password is incorrect.": "密码不正确。",
  "You're trying the demo.": "你正在试用演示账号。",
  "Only you can see this account, and it's cleared after a day.": "这个账号只有你能看到，一天后会被清除。",
  "Create your own account": "创建自己的账号",
  "Try the demo": "试用演示",
  "Just looking? Try Golfer with a sample account. No sign-up needed.": "只是看看？用示例账号试用 Golfer，无需注册。",
  "Demo account": "演示账号",
  "Welcome to the demo. Have a look around.": "欢迎试用演示，随便看看吧。",
  "This isn't available in the demo. Create an account to use it.": "演示账号无法使用此功能。创建账号后即可使用。",
  "Course details": "球场信息",
  "Hours": "营业时间",
  "Book a tee time ↗": "预订开球时间 ↗",
  "Search for tee times ↗": "搜索开球时间 ↗",
  "Call {phone}": "致电 {phone}",
  "Not listed. Check the course website.": "暂无信息，请查看球场网站。",
  "Mon": "周一", "Tue": "周二", "Wed": "周三", "Thu": "周四", "Fri": "周五", "Sat": "周六", "Sun": "周日",
  "Holidays": "节假日",
  "sunrise": "日出",
  "sunset": "日落",
  "closed": "休息",
  "Open 24 hours": "24 小时营业",
};
