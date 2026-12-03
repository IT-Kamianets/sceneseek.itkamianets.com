# Firebase у SceneSeek

Firebase — єдина платформа для акаунтів, Firestore та AI-агента. Окремі Worker, Cloud Functions,
сервер і Gemini API-ключ у коді не потрібні. Безкоштовні рівні Firebase AI Logic та Gemini мають
квоти.

## Увімкнути AI-агента

1. У [Firebase Console](https://console.firebase.google.com/project/sceneseek-8719f/overview)
   відкрий **AI Services → AI Logic → Get started**.
2. Обери **Gemini Developer API** й заверши налаштування.
3. Для опублікованого сайту створи в Google Cloud Console score-based **reCAPTCHA Enterprise key**
   типу **Web** і додай домен сайту. Не додавай `localhost` до production-ключа.
4. Повернись у **App Check → Apps**, відкрий рядок **SceneSeek Web** зі статусом **Unregistered**,
   зареєструй його з провайдером **reCAPTCHA Enterprise** й укажи створений ключ.
5. Скопіюй публічний **site key** у `firebase.appCheckSiteKey` у
   `src/environments/environment.prod.ts`. Приватний секрет reCAPTCHA сюди не вставляй.
6. Для локального запуску production-провайдер реєструвати не потрібно: запусти `npm start`, увійди
   й надішли перший запит агенту. У консолі браузера з’явиться debug token. Додай його в
   **App Check → Apps → Manage debug tokens**. Не додавай debug token до Git.

reCAPTCHA має безкоштовну квоту 10 000 перевірок на місяць; після її вичерпання без оплати
перевірки зупиняться до наступного місяця. Платіжний план для цього налаштування не вмикай.
[Firebase AI Logic та App Check](https://firebase.google.com/docs/ai-logic/app-check) ·
[квоти App Check](https://firebase.google.com/docs/app-check).

Після налаштування агент має шукати відео у Wikimedia Commons і показувати їх у чаті. Історія
звичайного пошуку зберігається окремо від чатів AI-агента.

## Авторизація та Firestore

- Увімкнені способи входу: **Email/Password** і **Google**.
- У **Authentication → Settings → Authorized domains** мають бути `localhost` та домен сайту.
- База Firestore створена у **Production mode**; опубліковані правила доступу мають відповідати
  [`../firestore.rules`](../firestore.rules), включно з розділами `agentChats`, вкладеними
  `messages` та `agentProjects`.

Збережені сцени, папки, історія пошуку та чати/проєкти AI-агента лежать у Firestore під UID
користувача. Якщо чати не з'являються в історії або не зберігаються, у Firebase Console відкрий
**Firestore Database → Rules**, встав вміст [`../firestore.rules`](../firestore.rules) і натисни
**Publish**. Правила дозволяють доступ лише власнику даних із відповідним UID. Пошук відео
звертається до Wikimedia Commons. Головна сторінка використовує локальну статичну добірку Coverr
і не звертається до Coverr під час роботи.
