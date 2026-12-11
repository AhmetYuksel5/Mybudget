// Firebase proje ayarların.
// Firebase Console > Proje Ayarları > Genel > "Uygulamalarınız" > Web uygulaması > SDK yapılandırması
// buradaki değerleri doldur.
//
// NOT: Uygulamayı Firebase Hosting'de (xxx.web.app) yayınlıyorsan bu dosyayı boş
// bırakabilirsin; ayarlar otomatik olarak /__/firebase/init.json adresinden okunur.
// Android/iOS (Capacitor) paketi yaparken ise mutlaka doldurmalısın.
//
// Bu değerler gizli değildir; güvenliği firestore.rules sağlar.
export const firebaseConfig = {
  apiKey: "AIzaSyA-2HBbPEnKhWxnrIh-zkPU2lbnM9WEDho",
  authDomain: "my-budget-0000.firebaseapp.com",
  projectId: "my-budget-0000",
  storageBucket: "my-budget-0000.firebasestorage.app",
  messagingSenderId: "545205215647",
  appId: "1:545205215647:web:e8eaacafbd58c7af915daa",
};

// Fiş / ekstre okuma için kullanılacak Gemini modeli (Firebase AI Logic).
// Firebase Console > AI Logic bölümünden etkinleştirilmesi gerekir.
// App Check (reCAPTCHA Enterprise) site anahtarı. Gizli değildir; yapay zeka isteklerini korur.
export const RECAPTCHA_SITE_KEY = "6LcrUUUuAAAAAM5gMv5z0dqVW7fAf0ADJ_OwwUq8";

export const AI_MODEL = "gemini-3.5-flash-lite";
