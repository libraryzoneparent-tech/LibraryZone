import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export const firebaseConfig = {
  apiKey: 'AIzaSyBhx7WvYaA-Xa6_N1NvbKiMEyo5dQD_O-A',
  authDomain: 'grade-manager-9ce66.firebaseapp.com',
  projectId: 'grade-manager-9ce66',
  storageBucket: 'grade-manager-9ce66.firebasestorage.app',
  messagingSenderId: '1091131932341',
  appId: '1:1091131932341:web:f3c66a7b8aeb2f99af48fc',
  measurementId: 'G-3TV84WS2FW'
};

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
export const db = getFirestore(firebaseApp);
