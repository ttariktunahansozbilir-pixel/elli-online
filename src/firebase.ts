import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

export async function ensureAnonymousAuth(): Promise<string> {
  if (auth.currentUser) return auth.currentUser.uid;
  const cred = await signInAnonymously(auth);
  return cred.user.uid;
}

import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  linkWithCredential,
  linkWithPopup,
  EmailAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';

const googleProvider = new GoogleAuthProvider();

export async function signInWithGoogleAccount() {
  const current = auth.currentUser;
  if (current && current.isAnonymous) {
    try {
      const res = await linkWithPopup(current, googleProvider);
      return res.user;
    } catch (e: any) {
      if (e?.code === 'auth/credential-already-in-use') {
        const res = await signInWithPopup(auth, googleProvider);
        return res.user;
      }
      throw e;
    }
  }
  const res = await signInWithPopup(auth, googleProvider);
  return res.user;
}

export async function registerWithEmail(email: string, pass: string) {
  const current = auth.currentUser;
  if (current && current.isAnonymous) {
    const cred = EmailAuthProvider.credential(email, pass);
    const res = await linkWithCredential(current, cred);
    return res.user;
  }
  const res = await createUserWithEmailAndPassword(auth, email, pass);
  return res.user;
}

export async function loginWithEmail(email: string, pass: string) {
  const res = await signInWithEmailAndPassword(auth, email, pass);
  return res.user;
}

export async function logoutAccount() {
  await signOut(auth);
  return ensureAnonymousAuth();
}
