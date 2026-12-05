# 🌧️ ঝড়ি এলার্ট • Jhori Alert (v2.6.1)
### বাংলাদেশের ৬টি ঋতুর সর্ব-দুর্যোগ ইউনিফাইড ওয়েদার ইঞ্জিন, ১৫-মিনিট প্রিসিশন পূর্বাভাস ও বাংলা ভয়েস এলার্ট অ্যাপ

<p align="center">
  <img src="https://raw.githubusercontent.com/JahidGittu/Jhori-Alert/main/icon.jpg" alt="Jhori Alert App Icon" width="130" style="border-radius: 28px; box-shadow: 0 10px 30px rgba(0,0,0,0.5);" />
</p>

<p align="center">
  <a href="https://github.com/JahidGittu/Jhori-Alert-App/releases/latest/download/Jhori-Alert-v2.6.1.apk">
    <img src="https://img.shields.io/badge/Download_APK-v2.6.1_Latest-38bdf8?style=for-the-badge&logo=android&logoColor=white" alt="Download APK" />
  </a>
  <img src="https://img.shields.io/badge/Version-v2.6.1-emerald?style=for-the-badge" alt="Version 2.6.1" />
  <img src="https://img.shields.io/badge/Platform-Android_APK_%7C_PWA-blueviolet?style=for-the-badge" alt="Platform" />
  <img src="https://img.shields.io/badge/Offline_Ready-100%25-green?style=for-the-badge" alt="Offline Ready" />
</p>

---

## 📱 অ্যাপ পরিচিতি
**ঝড়ি এলার্ট (Jhori Alert)** হলো বাংলাদেশের আবহাওয়ার জন্য বিশেষভাবে নির্মিত একটি ওয়েদার ফোরকাস্ট, ১৫-মিনিট প্রিসিশন বৃষ্টির আগাম সতর্কতা ও বাংলা ভয়েস এলার্ট অ্যাপ। অ্যাপ বন্ধ থাকলেও আপনার এলাকায় বৃষ্টির **১৫ মিনিট, ৩০ মিনিট ও ১ ঘণ্টা পূর্বে** এটি স্বয়ংক্রিয় পুশ নোটিফিকেশন ও বাংলা ভয়েস এলার্ট দিয়ে সতর্ক করে।

---

## 🌟 প্রধান প্রধান ফিচারসমূহ (v2.6.1 — সর্ব-ঋতু এন্টারপ্রাইজ এডিশন)

### 🎯 ১. একক কেন্দ্রীয় সর্ব-ঋতু মেটিওরোলজি ইঞ্জিন (Single Source of Truth)
- Open-Meteo স্ট্যান্ডার্ড API-এর `current`, `hourly`, `minutely_15` ও `daily` (`sunrise`, `sunset`, `dew_point_2m`, `visibility`, `wind_gusts_10m`) ডেটা একক WMO কোড (০–৯৯), মি.মি./ঘণ্টা ও দমকা হাওয়ার মানদণ্ডে প্রক্রিয়াকরণ।
- হিরো কার্ড (অনুভূত তাপমাত্রা ও দমকা হাওয়াসহ), রেইন মিটার, আওয়ারলি পূর্বাভাস, ২৪ ঘণ্টার টাইমলাইন, ৪-স্লট কার্ড, এলার্ট ব্যানার, PWA Service Worker ও Android নেটিভ সার্ভিস — সর্বত্র ১০০% সামঞ্জস্যপূর্ণ ও নির্ভুল তথ্য।
- ঘূর্ণিঝড়/কালবৈশাখী (≥৪৫ কি.মি. বাতাস / ≥৬২ কি.মি. দমকা), তীব্র তাপপ্রবাহ (≥৪০°C / অনুভূত ≥৪৪°C), শৈত্যপ্রবাহ (≤১০°C) এবং ঘন কুয়াশার স্বয়ংক্রিয় সতর্কতা।

### ⏰ ২. গ্যাপ-ফ্রি ১৫, ৩০ ও ৬০ মিনিট ব্যাকগ্রাউন্ড নোটিফিকেশন
- 🚨 **১৫ মিনিট এলার্ট:** বৃষ্টি শুরুর ৫–২১ মিনিট পূর্বে জরুরি পুশ ও ভাইব্রেশন।
- ⚠️ **৩০ মিনিট এলার্ট:** বৃষ্টি শুরুর ২২–৪৪ মিনিট পূর্বে সতর্কবার্তা।
- ⏰ **১ ঘণ্টা এলার্ট:** বৃষ্টি শুরুর ৪৫–৭৫ মিনিট পূর্বে আগাম ছাতা রাখার রিমাইন্ডার।
- **২৪/৭ নিরবচ্ছিন্ন কভারেজ:** `forecast_days=2` ও Doze-সেফ Android অ্যালার্ম শিডিউলিংয়ের ফলে মধ্যরাত (১০:৩০–১২:০০) এবং ফোন লক থাকা অবস্থাতেও এলার্ট মিস হয় না।

### 🌅 ৩. আসল সূর্যোদয়/সূর্যাস্ত ও `Asia/Dhaka` টাইমজোন নির্ভুলতা
- Open-Meteo `is_day` ও `daily=sunrise,sunset` ডেটা ব্যবহার করে গ্রীষ্ম ও শীত উভয় ঋতুতেই সঠিক দিন/রাত নির্ণয়।
- ডিভাইসের টাইমজোন যাই হোক না কেন, সব সময় ও ফ্লোর-আওয়ার ম্যাচিং `Asia/Dhaka (UTC+06:00)` অনুযায়ী সঠিকভাবে হিসাব হয়।

### 🔊 ৪. পরিশুদ্ধ বাংলা ভয়েস বুলেটিন (Audio Narration)
- বর্তমান সময় থেকে আগামী ২৪ ঘণ্টার ৪টি ক্রোনোলজিক্যাল স্লটের পূর্ণাঙ্গ বাংলা ভয়েস পূর্বাভাস।
- দশমিক সংখ্যা প্রাকৃতিকভাবে উচ্চারিত হয় (`২.৫` → `২ দশমিক ৫ মিলিমিটার`) এবং Android WebView-সেফ ফলব্যাক যুক্ত।

### 📶 ৫. অফলাইন ক্যাশ, ইন-অ্যাপ আপডেট ও পূর্ণাঙ্গ বাংলাদেশ ডেটাবেস
- ৮টি বিভাগ, ৬৪টি জেলা এবং ৪৯২টি উপজেলার ড্রপডাউন, কাস্টম গ্রাম/মহল্লা এডিট ও GPS লোকেশন।
- ভার্সন-ভিত্তিক নির্ভরযোগ্য ইন-অ্যাপ আপডেট চেকার ও নিরাপদ অফলাইন PWA ক্যাশ।

---

## 📥 সরাসরি APK ডাউনলোড ও ইনস্টলেশন

1. সর্বশেষ সাইনড APK ফাইলটি ডাউনলোড করুন:
   - 👉 **[Jhori-Alert-v2.6.1.apk সরাসরি ডাউনলোড করুন](https://github.com/JahidGittu/Jhori-Alert-App/releases/latest/download/Jhori-Alert-v2.6.1.apk)**
2. আপনার ফোনের **Downloads** ফোল্ডার থেকে `Jhori-Alert-v2.6.1.apk` ওপেন করে **Install** এ চাপুন।
3. প্রথমবার চালু করে আপনার বিভাগ, জেলা ও উপজেলা সিলেক্ট করে **"শুরু করুন"** চাপুন।

---

## 🛠️ প্রযুক্তিগত কাঠামো (Tech Stack)
- **Frontend:** Vanilla JavaScript (ES6+), HTML5, Responsive CSS, PWA Service Worker
- **Mobile Engine:** Capacitor 7 (Pinned) / Android WebView + Doze-Safe Native `WeatherCheckReceiver`
- **Weather API:** Open-Meteo Forecast API (`current`, `hourly`, `minutely_15`, `daily`)
- **CI/CD:** GitHub Actions Automated Signed Release APK Pipeline

---

<p align="center">
  <b>Developed with ❤️ for Bangladesh 🇧🇩</b><br>
  <i>ঝড়ি এলার্ট — সঠিক সময়ে বৃষ্টির সঠিক পূর্বাভাস</i>
</p>
