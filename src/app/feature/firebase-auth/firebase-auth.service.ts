import { PLATFORM_ID, Service, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import type { Auth, User } from 'firebase/auth';
import { environment } from '../../../environments/environment';

export interface SceneSeekUser {
	uid: string;
	email: string | null;
	displayName: string | null;
	photoURL: string | null;
	providerIds: string[];
	isAnonymous: boolean;
}

type FirebaseAuthSdk = typeof import('firebase/auth');

@Service()
export class FirebaseAuthService {
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _firebaseConfig = environment.firebase;
	private _authPromise: Promise<{ auth: Auth; sdk: FirebaseAuthSdk }> | null = null;
	private _anonymousSignInPromise: Promise<SceneSeekUser> | null = null;
	private _resolveAuthReady!: () => void;
	private readonly _authReadyPromise = new Promise<void>((resolve) => {
		this._resolveAuthReady = resolve;
	});
	readonly user = signal<SceneSeekUser | null>(null);
	readonly authReady = signal(false);
	readonly isConfigured = computed(() =>
		Boolean(
			this._firebaseConfig.apiKey &&
			this._firebaseConfig.authDomain &&
			this._firebaseConfig.projectId &&
			this._firebaseConfig.appId,
		),
	);

	async initialize() {
		if (!isPlatformBrowser(this._platformId) || !this.isConfigured()) {
			this._markAuthReady();
			return;
		}

		try {
			await this._getAuth();
		} catch {
			this._markAuthReady();
		}
	}

	async waitUntilReady() {
		if (!isPlatformBrowser(this._platformId)) {
			return;
		}
		if (!this.authReady()) {
			await this.initialize();
			await this._authReadyPromise;
		}
	}

	async signIn(email: string, password: string) {
		await this.waitUntilReady();
		const { auth, sdk } = await this._getAuth();
		try {
			const credential = await sdk.signInWithEmailAndPassword(auth, email.trim(), password);
			this.user.set(this._mapUser(credential.user));
		} catch (error) {
			throw new Error(this._errorMessage(error));
		}
	}

	async signInWithGoogle(preserveGuestData = true) {
		await this.waitUntilReady();
		const { auth, sdk } = await this._getAuth();
		try {
			if (Capacitor.isNativePlatform()) {
				const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
				const result = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
				const idToken = result.credential?.idToken;
				if (!idToken) throw new Error('Google did not return a sign-in token. Please try again.');
				const credential = sdk.GoogleAuthProvider.credential(idToken, result.credential?.accessToken);
				const currentUser = auth.currentUser;
				const authResult = currentUser?.isAnonymous && preserveGuestData
					? await sdk.linkWithCredential(currentUser, credential)
					: await sdk.signInWithCredential(auth, credential);
				this.user.set(this._mapUser(authResult.user));
				return;
			}

			const provider = new sdk.GoogleAuthProvider();
			provider.setCustomParameters({ prompt: 'select_account' });
			const currentUser = auth.currentUser;
			const credential = currentUser?.isAnonymous && preserveGuestData
				? await sdk.linkWithPopup(currentUser, provider)
				: await sdk.signInWithPopup(auth, provider);
			this.user.set(this._mapUser(credential.user));
		} catch (error) {
			throw new Error(Capacitor.isNativePlatform() ? this._googleErrorMessage(error) : this._errorMessage(error));
		}
	}

	async ensureAnonymousUser() {
		await this.waitUntilReady();
		if (this._anonymousSignInPromise) return this._anonymousSignInPromise;
		this._anonymousSignInPromise = (async () => {
			const { auth, sdk } = await this._getAuth();
			if (auth.currentUser) {
				const user = this._mapUser(auth.currentUser)!;
				this.user.set(user);
				return user;
			}
			const credential = await sdk.signInAnonymously(auth);
			const user = this._mapUser(credential.user)!;
			this.user.set(user);
			return user;
		})().catch((error) => { throw new Error(this._errorMessage(error)); });
		try {
			return await this._anonymousSignInPromise;
		} finally {
			this._anonymousSignInPromise = null;
		}
	}

	async createAccount(email: string, password: string, displayName: string) {
		await this.waitUntilReady();
		const { auth, sdk } = await this._getAuth();
		try {
			const currentUser = auth.currentUser;
			const credential = currentUser?.isAnonymous
				? await sdk.linkWithCredential(
						currentUser,
						sdk.EmailAuthProvider.credential(email.trim(), password),
					)
				: await sdk.createUserWithEmailAndPassword(auth, email.trim(), password);
			const name = displayName.trim();
			if (name) {
				await sdk.updateProfile(credential.user, { displayName: name });
			}
			this.user.set(this._mapUser(credential.user));
		} catch (error) {
			throw new Error(this._errorMessage(error));
		}
	}

	async sendPasswordReset(email: string) {
		const { auth, sdk } = await this._getAuth();
		try {
			auth.languageCode = 'en';
			await sdk.sendPasswordResetEmail(auth, email.trim());
		} catch (error) {
			if (this._errorCode(error) === 'auth/user-not-found') {
				return;
			}
			throw new Error(this._errorMessage(error));
		}
	}

	async signOut() {
		const { auth, sdk } = await this._getAuth();
		await sdk.signOut(auth);
		this.user.set(null);
	}

	async deleteAccount(password?: string) {
		await this.waitUntilReady();
		const { auth, sdk } = await this._getAuth();
		const user = auth.currentUser;
		if (!user) throw new Error('Sign in to your account before deleting it.');

		const providerIds = user.providerData.map((provider) => provider.providerId);
		try {
			if (user.isAnonymous) {
				// Anonymous users only need the explicit confirmation in the profile dialog.
			} else if (providerIds.includes('google.com')) {
				if (Capacitor.isNativePlatform()) {
					const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
					const result = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
					const idToken = result.credential?.idToken;
					if (!idToken) throw new Error('Google did not return a sign-in token. Please try again.');
					await sdk.reauthenticateWithCredential(
						user,
						sdk.GoogleAuthProvider.credential(idToken, result.credential?.accessToken),
					);
				} else {
					await sdk.reauthenticateWithPopup(user, new sdk.GoogleAuthProvider());
				}
			} else if (providerIds.includes('password') && user.email && password) {
				await sdk.reauthenticateWithCredential(user, sdk.EmailAuthProvider.credential(user.email, password));
			} else if (providerIds.includes('password')) {
				throw new Error('Enter your password to continue.');
			} else {
				throw new Error('This sign-in method cannot confirm account deletion yet.');
			}
		} catch (error) {
			if (error instanceof Error && !('code' in error)) throw error;
			throw new Error(this._accountDeletionAuthError(error));
		}

		try {
			await this._deleteUserData(user.uid);
		} catch {
			throw new Error('Could not delete your SceneSeek data. Your account is still active. Check Firestore rules and try again.');
		}

		try {
			await sdk.deleteUser(user);
			this.user.set(null);
		} catch (error) {
			throw new Error(this._accountDeletionAuthError(error));
		}
	}

	private async _getAuth(): Promise<{ auth: Auth; sdk: FirebaseAuthSdk }> {
		if (!isPlatformBrowser(this._platformId)) {
			throw new Error('Sign-in is available in a browser.');
		}
		if (!this.isConfigured()) {
			throw new Error('Firebase sign-in is not configured yet. No data was sent.');
		}
		if (!this._authPromise) {
			this._authPromise = this._createAuth();
		}

		try {
			return await this._authPromise;
		} catch (error) {
			this._authPromise = null;
			throw error;
		}
	}

	private async _createAuth(): Promise<{ auth: Auth; sdk: FirebaseAuthSdk }> {
		const [appSdk, sdk] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
		const app = appSdk.getApps()[0] ?? appSdk.initializeApp(this._firebaseConfig);
		const isNative = Capacitor.isNativePlatform();
		const auth = isNative
			? sdk.initializeAuth(app, { persistence: sdk.indexedDBLocalPersistence })
			: sdk.getAuth(app);
		auth.languageCode = 'en';
		if (!isNative) await sdk.setPersistence(auth, sdk.browserLocalPersistence);
		sdk.onAuthStateChanged(auth, (user) => {
			this.user.set(this._mapUser(user));
			this._markAuthReady();
		});
		return { auth, sdk };
	}

	private _markAuthReady() {
		this.authReady.set(true);
		this._resolveAuthReady();
	}

	private _mapUser(user: User | null): SceneSeekUser | null {
		return user
			? {
					uid: user.uid,
					email: user.email,
					displayName: user.displayName,
					photoURL: user.photoURL,
					providerIds: user.providerData.map((provider) => provider.providerId),
					isAnonymous: user.isAnonymous,
				}
			: null;
	}

	private async _deleteUserData(userUid: string) {
		const [appSdk, firestoreSdk] = await Promise.all([import('firebase/app'), import('firebase/firestore')]);
		const app = appSdk.getApps()[0] ?? appSdk.initializeApp(this._firebaseConfig);
		const firestore = firestoreSdk.getFirestore(app);
		const deleteCollection = async (path: string) => {
			const snapshot = await firestoreSdk.getDocs(firestoreSdk.collection(firestore, path));
			for (let index = 0; index < snapshot.docs.length; index += 450) {
				const batch = firestoreSdk.writeBatch(firestore);
				for (const entry of snapshot.docs.slice(index, index + 450)) batch.delete(entry.ref);
				await batch.commit();
			}
		};
		const chatsPath = `users/${userUid}/agentChats`;
		const chats = await firestoreSdk.getDocs(firestoreSdk.collection(firestore, chatsPath));
		for (const chat of chats.docs) {
			await deleteCollection(`${chatsPath}/${chat.id}/messages`);
		}
		await deleteCollection(chatsPath);
		await Promise.all([
			deleteCollection(`users/${userUid}/savedScenes`),
			deleteCollection(`users/${userUid}/savedFolders`),
			deleteCollection(`users/${userUid}/searchHistory`),
			deleteCollection(`users/${userUid}/viewedScenes`),
			deleteCollection(`users/${userUid}/agentProjects`),
		]);
	}

	private _accountDeletionAuthError(error: unknown): string {
		const code = this._errorCode(error);
		if (code === 'auth/requires-recent-login') return 'Please verify your account again before deleting it.';
		if (code === 'auth/popup-closed-by-user') return 'Google verification was canceled. Your account was not deleted.';
		if (code === 'auth/popup-blocked') return 'Your browser blocked Google verification. Allow pop-ups and try again.';
		if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') return 'The password is incorrect. Your account was not deleted.';
		return 'Could not finish deleting the account. Please try again.';
	}

	private _errorMessage(error: unknown): string {
		const code = this._errorCode(error);
		const messages: Record<string, string> = {
			'auth/invalid-credential': 'The email address or password is incorrect.',
			'auth/invalid-email': 'Check the email address format.',
			'auth/email-already-in-use': 'An account with this email address already exists. Sign in or reset your password.',
			'auth/weak-password': 'Choose a password with at least 8 characters.',
			'auth/too-many-requests': 'Too many attempts. Please try again later.',
			'auth/network-request-failed': 'Could not connect. Check your internet connection and try again.',
			'auth/user-disabled': 'This account is temporarily unavailable.',
			'auth/operation-not-allowed': 'This sign-in method is not enabled in Firebase yet.',
			'auth/unauthorized-domain': 'This domain has not been added to the authorized domains in Firebase.',
			'auth/popup-closed-by-user': 'Google sign-in was canceled.',
			'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups and try again.',
			'auth/cancelled-popup-request': 'Google sign-in was canceled. Please try again.',
			'auth/account-exists-with-different-credential': 'An account for this email uses a different sign-in method. Try that method instead.',
			'auth/credential-already-in-use': 'This account is already connected to another SceneSeek account. Your guest session is unchanged; connect a different account or sign in before saving new data.',
		};
		if (code && messages[code]) return messages[code];
		const detail = this._errorDetail(error);
		return detail || 'Something went wrong. Please try again.';
	}

	private _googleErrorMessage(error: unknown): string {
		const code = this._errorCode(error);
		if (code === 'auth/invalid-credential' || code === 'auth/invalid-app-credential') {
			return 'Google sign-in could not be verified. Check that the Android SHA-1 fingerprint is added in Firebase and download the updated google-services.json.';
		}
		if (code === 'auth/operation-not-allowed') {
			return 'Google sign-in is not enabled in Firebase Authentication.';
		}
		if (code === 'auth/credential-already-in-use') {
			return 'This Google account is already linked to another SceneSeek account. Sign in to that account first.';
		}
		if (code === 'auth/account-exists-with-different-credential') {
			return 'An account with this email already exists using another sign-in method. Sign in with that method first.';
		}
		return this._errorMessage(error);
	}

	private _errorDetail(error: unknown): string {
		if (error instanceof Error && error.message.trim()) return error.message.trim();
		if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
			return error.message.trim();
		}
		return '';
	}

	private _errorCode(error: unknown): string {
		return typeof error === 'object' && error !== null && 'code' in error
			? String(error.code)
			: '';
	}
}
