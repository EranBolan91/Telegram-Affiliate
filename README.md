# affiliate-relay

שירות NestJS שמאזין לערוצי דילים בטלגרם, מזהה קישורי אמזון, מחליף אותם לקישור אפילייט שלך (לפי החנות), כותב טקסט קצר עם AI ומפרסם בקבוצה/ערוץ שלך דרך בוט.

## איך זה עובד

```
ערוץ מקור ──(חשבון טלגרם נפרד, GramJS)──▶ ListenerService
                                           (האזנה + בדיקה כל דקה, POLL_INTERVAL_MS)
   ▼
RelayService
   1. AmazonLinkService  – מוצא קישורים (גם מוסתרים מאחורי מילה או כפתור),
                           פותח amzn.to / a.co, מוציא ASIN, בונה
                           https://www.amazon.XX/dp/ASIN?tag=התג-שלך
                           חנות בלי תג ← מדלג
   2. SeenStore          – אותו מוצר מכמה ערוצים מתפרסם פעם אחת (72 שעות)
   3. CaptionService     – מנסח מחדש עם Claude (בלי מפתח: הטקסט המקורי בלי קישורים)
   4. PublisherService   – sendPhoto / sendMessage דרך Bot API + שורת גילוי נאות
```

## הקמה

1. **מפתחות API של טלגרם** – נכנסים עם החשבון הנפרד ל-https://my.telegram.org ← API development tools, ולוקחים `api_id` ו-`api_hash`.
2. **בוט** – ב-@BotFather: `/newbot`, לוקחים את הטוקן. מוסיפים את הבוט כמנהל בקבוצה/ערוץ שלך עם הרשאת פרסום.
3. **קונפיגורציה**
   ```bash
   npm install
   cp .env.example .env    # למלא TG_API_ID, TG_API_HASH, BOT_TOKEN, TARGET_CHAT, AMAZON_TAGS, SOURCE_CHANNELS
   npm run login           # טלפון + קוד ← מדפיס TG_SESSION, להדביק ב-.env
   ```
   ב-`AMAZON_TAGS` רושמים תג לכל חנות שנרשמת אליה: `amazon.com=xxx-20,amazon.de=xxx-21`.
4. **הרצה ניסיונית** – `DRY_RUN=true` (ברירת המחדל): השירות רק מדפיס ללוג מה היה מפרסם.
   ```bash
   npm run start:dev       # DEBUG=1 ללוג מפורט
   ```
5. כשהלוג נראה טוב: `DRY_RUN=false`, ואז `npm run build && npm start`.

אם חסרה הגדרה או שההתחברות לטלגרם נכשלה, השירות כותב שגיאה ויוצא (קוד 1) במקום לרוץ בלי לעשות כלום.

### הרצה ב-Docker

```bash
cp .env.example .env                                 # למלא כמו למעלה
docker compose run --rm relay npm run login:prod     # פעם אחת, להדביק את TG_SESSION ב-.env
docker compose up -d --build
docker compose logs -f
```

`data/` נשמרת בתיקייה המקומית, כך שהזיכרון של מה שכבר פורסם שורד הפעלה מחדש.

`TARGET_CHAT`: לערוץ/קבוצה ציבוריים `@username`; לפרטיים המזהה המספרי (`-100...`) – אפשר לקבל אותו אם מעבירים הודעה מהקבוצה ל-@userinfobot.

## בדיקות

```bash
npm test     # 31 בדיקות: זיהוי קישורים, ASIN, החלפת תג, חנויות בלי תג, כפילויות (גם במקביל), פורמט הודעה, תור וניסיונות חוזרים
```

## דברים שכדאי לדעת

- **גילוי נאות** – אמזון דורשת לציין בכל פוסט שזה קישור שותפים. זה ה-`DISCLOSURE`, ומתווסף אוטומטית.
- **שורות פרסומת של ערוץ המקור** – `REMOVE_LINES` מוחק מהטקסט כל שורה שמכילה אחד מהביטויים (מופרדים ב-`|`).
- **טקסט ותמונות מהמקור** – ה-AI מנסח מחדש כדי לא להעתיק מילה במילה, אבל התמונה עדיין של ערוץ המקור. כשתקבל גישה ל-Amazon Product Advertising API (בדרך כלל אחרי המכירות הראשונות), עדיף לקחת תמונה ומחיר משם.
- **החשבון המאזין** – משתמש רגיל שמחובר דרך API. לא להאזין למאות ערוצים ולא לשלוח ממנו הודעות, כדי לא לקבל הגבלה מטלגרם. ה-`TG_SESSION` הוא כניסה מלאה לחשבון – לשמור בסוד.
- **פריסה** – זה worker בלי HTTP. מתאים ל-pm2, Docker על VPS, או ל-home lab. הקובץ `data/seen.json` צריך להישמר בין הפעלות (volume).
