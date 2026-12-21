import { useState } from "react";

const GROUPS: [string, string][] = [
  ["😀", "😀 😃 😄 😁 😆 😅 😂 🤣 🥲 ☺️ 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🫣 🤭 🫢 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 😈 👿 👻 💀 🤡 💩 😺 😸 😹 😻 😼 😽 🙀 😿 😾"],
  ["❤️", "❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 🩷 🩵 💔 ❤️‍🔥 ❤️‍🩹 ❣️ 💕 💞 💓 💗 💖 💘 💝 💋 💌 💯 💢 💥 💫 💦 💨 🔥 ✨ ⭐ 🌟"],
  ["👍", "👍 👎 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 👀 👄 👶 👦 👧 👨 👩 👴 👵 🙋 🙆 🙅 🤷 🤦 🙇 💃 🕺 👫 👩‍❤️‍👨 💏 👨‍👩‍👧 👨‍👩‍👦"],
  ["🌸", "🌸 🌺 🌹 🌷 🌻 🌼 💐 🪷 🌱 🌴 🍀 🍂 🌍 🌙 🌞 ☀️ ⛅ 🌧️ ⛈️ ❄️ 🌈 ☔ 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐯 🦁 🐮 🐷 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦋 🐝 🐞 🐢 🐍 🐠 🐬 🐘 🦚 🦜"],
  ["🎉", "🎉 🎊 🎂 🍰 🎁 🎈 🎆 🎇 🪔 🥳 🍾 🥂 🍻 ☕ 🍵 🥤 🍕 🍔 🍟 🌮 🍜 🍛 🍚 🍎 🍌 🍉 🍇 🍓 🥭 🍫 🍭 🍿 🍩 🍪 ⚽ 🏏 🏀 🎮 🎬 🎵 🎶 🎤 🎸 🚗 🏍️ ✈️ 🚀 🏠 🏖️ 📱 💻 📷 💡 📚 💰 💸 ⏰ 🎯 🏆 🥇"],
  ["✅", "✅ ❌ ❓ ❗ ‼️ ⚠️ 🚫 💤 🔔 🔕 🔒 🔑 📍 📌 📎 ✏️ 📅 ⏳ ➕ ➖ ➡️ ⬅️ ⬆️ ⬇️ 🔄 🆗 🆒 🆕 🕉️ ☮️ ♾️ 🇮🇳 🏳️ 🏁 1️⃣ 2️⃣ 3️⃣"],
];
const recent = () => JSON.parse(localStorage.getItem("emojis") ?? "[]") as string[];

export function EmojiPanel({ onPick }: { onPick: (e: string) => void }) {
  const [group, setGroup] = useState(0);
  const [last] = useState(recent);
  const pick = (e: string) => { localStorage.setItem("emojis", JSON.stringify([e, ...recent().filter((x) => x !== e)].slice(0, 24))); onPick(e); };
  const grid = (list: string[]) => <div className="emoji-grid">{list.map((e) => <button key={e} type="button" onClick={() => pick(e)}>{e}</button>)}</div>;
  return (
    // Keeps the cursor in the message box while picking.
    <div className="emoji-panel" onMouseDown={(e) => e.preventDefault()}>
      <div className="emoji-tabs">{GROUPS.map(([t], i) => <button key={t} type="button" className={i === group ? "on" : ""} onClick={() => setGroup(i)}>{t}</button>)}</div>
      <div className="emoji-scroll">{group === 0 && last.length > 0 && <><small>Recently used</small>{grid(last)}</>}{grid(GROUPS[group][1].split(" "))}</div>
    </div>
  );
}
