// The short names people already type from Discord, where Unicode's own name is another
// ("party popper" is :tada:). Read with emoji-data.ts; the first name of each is the one shown.
export const SHORT_NAMES: Record<string, string> = Object.fromEntries(`
😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing satisfied|😅 sweat_smile|🤣 rofl|😂 joy|🙂 slight_smile|🙃 upside_down|😉 wink|😊 blush|😇 innocent|🥰 smiling_face_with_3_hearts
😍 heart_eyes|🤩 star_struck|😘 kissing_heart|😗 kissing|😚 kissing_closed_eyes|😙 kissing_smiling_eyes|😋 yum|😛 stuck_out_tongue|😜 stuck_out_tongue_winking_eye
😝 stuck_out_tongue_closed_eyes|🤑 money_mouth|🤗 hugging|🤭 hand_over_mouth|🤔 thinking|🤐 zipper_mouth|🤨 raised_eyebrow|😑 expressionless|😶 no_mouth|😏 smirk|😒 unamused
🙄 rolling_eyes|😬 grimacing|😌 relieved|😔 pensive|😪 sleepy|😴 sleeping|😷 mask|🤒 thermometer_face|🤕 head_bandage|😵 dizzy_face|🤠 cowboy|😎 sunglasses|🤓 nerd|🧐 monocle
😕 confused|😟 worried|🙁 slight_frown|😮 open_mouth|😯 hushed|😲 astonished|😳 flushed|😦 frowning|😧 anguished|😨 fearful|😰 cold_sweat|😥 disappointed_relieved|😢 cry|😭 sob
😱 scream|😖 confounded|😣 persevere|😞 disappointed|😓 sweat|😩 weary|😤 triumph|😡 rage|😠 angry|🤬 face_with_symbols_over_mouth|😈 smiling_imp|👿 imp|💩 poop shit hankey
🤡 clown|👾 space_invader|😺 smiley_cat|😹 joy_cat|🙈 see_no_evil|🙉 hear_no_evil|🙊 speak_no_evil|💋 kiss|💘 cupid|💝 gift_heart|💗 heartpulse|💓 heartbeat|❤️ heart|💯 100
💢 anger|💥 boom|💦 sweat_drops|💨 dash|👋 wave|🖐️ hand_splayed|🖖 vulcan|✌️ v|🤞 fingers_crossed|🤟 love_you_gesture|🤘 metal|🤙 call_me|👈 point_left|👉 point_right
👆 point_up_2|👇 point_down|☝️ point_up|👍 thumbsup +1|👎 thumbsdown -1|✊ fist|👊 punch|🤛 left_facing_fist|🤜 right_facing_fist|👏 clap|🙌 raised_hands|🙏 pray|💅 nail_care
💪 muscle|👄 lips|🤦 face_palm facepalm|🤷 shrug|🙋 raising_hand|🙇 bow|🏃 runner|💃 dancer|🐶 dog|🐱 cat|🐷 pig|🐼 panda_face|🐝 bee|🐳 whale|🍎 apple|🍟 fries|🍜 ramen|🎂 birthday
🍰 cake|☕ coffee|🍺 beer|🍻 beers|🥂 champagne_glass|🍾 champagne|🌍 earth_africa|🌎 earth_americas|🌏 earth_asia|🏢 office|🚗 red_car|🚲 bike|🚨 rotating_light
⏳ hourglass_flowing_sand|⌛ hourglass|🕐 clock1|☀️ sunny|🌟 star2|🌠 stars|⛅ partly_sunny|🌧️ cloud_rain|⛈️ thunder_cloud_rain|☔ umbrella|⚡ zap|⛄ snowman|☃️ snowman2
🔥 flame|🌊 ocean|🎃 jack_o_lantern|🎉 tada|🎁 gift|🥇 first_place|🥈 second_place|🥉 third_place|⚽ soccer|🎯 dart|🧩 jigsaw|🎨 art|👓 eyeglasses|💎 gem|🎶 notes|🎧 headphones
📱 iphone|💻 computer|🖥️ desktop|💿 cd|📺 tv|💡 bulb|📖 book|💰 moneybag|💵 dollar|📧 e_mail|📬 mailbox_with_mail|✏️ pencil2|📝 pencil|📅 date|📆 calendar
📈 chart_with_upwards_trend|📉 chart_with_downwards_trend|🔒 lock|🔓 unlock|🛠️ tools|🚫 no_entry_sign|⬆️ arrow_up|↗️ arrow_upper_right|➡️ arrow_right|⬇️ arrow_down
⬅️ arrow_left|🔄 arrows_counterclockwise|🔙 back|▶️ arrow_forward|⏩ fast_forward|➕ heavy_plus_sign|➖ heavy_minus_sign|✖️ heavy_multiplication_x|❓ question|❗ exclamation
♻️ recycle|✅ white_check_mark|☑️ ballot_box_with_check|✔️ heavy_check_mark|❌ x|❎ negative_squared_cross_mark|™️ tm|🆕 new|🆗 ok|🆘 sos|🆒 cool|🆓 free|🔕 no_bell|🔇 mute
🔈 speaker|🔊 loud_sound|📣 mega|🔍 mag|🔎 mag_right|🏁 checkered_flag|🚩 triangular_flag_on_post|🐕 dog2|🐈 cat2|🐖 pig2|🐋 whale2|🕶️ dark_sunglasses|💏 couplekiss|☂️ umbrella2
`.trim().split(/[|\n]/).map((pair) => { const at = pair.indexOf(' '); return [pair.slice(0, at), pair.slice(at + 1)] }))
