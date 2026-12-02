import { PLATFORM_ID, Service, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import type { Firestore } from 'firebase/firestore';
import { environment } from '../../../environments/environment';
import { FirebaseAuthService } from '../firebase-auth/firebase-auth.service';

export const SCENE_INTERESTS = [
	{ id: 'nature', label: 'Nature', icon: 'landscape' },
	{ id: 'people', label: 'People', icon: 'groups' },
	{ id: 'aesthetics', label: 'Aesthetics', icon: 'auto_awesome' },
	{ id: 'city', label: 'City life', icon: 'location_city' },
	{ id: 'travel', label: 'Travel', icon: 'flight_takeoff' },
	{ id: 'architecture', label: 'Architecture', icon: 'apartment' },
	{ id: 'animals', label: 'Animals', icon: 'pets' },
	{ id: 'food', label: 'Food & drink', icon: 'restaurant' },
	{ id: 'art', label: 'Art & culture', icon: 'palette' },
	{ id: 'cinematic', label: 'Cinematic scenes', icon: 'movie' },
] as const;

export type SceneInterestId = (typeof SCENE_INTERESTS)[number]['id'];
type FirestoreSdk = typeof import('firebase/firestore');

@Service()
export class UserPreferencesService {
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _auth = inject(FirebaseAuthService);
	private _firestorePromise: Promise<{ firestore: Firestore; sdk: FirestoreSdk }> | null = null;

	async saveInterests(interests: readonly SceneInterestId[]) {
		const normalized = [...new Set(interests)];
		this.saveLocally(normalized);
		const user = await this._auth.ensureAnonymousUser();
		const { firestore, sdk } = await this._getFirestore();
		await sdk.setDoc(
			sdk.doc(firestore, 'users', user.uid, 'preferences', 'onboarding'),
			{ interests: normalized, updatedAt: sdk.serverTimestamp() },
			{ merge: true },
		);
	}

	saveLocally(interests: readonly SceneInterestId[]) {
		if (!isPlatformBrowser(this._platformId)) return;
		try {
			window.localStorage.setItem('sceneseek.native-interests.v1', JSON.stringify(interests));
		} catch {
			// Local preferences are an optional offline fallback.
		}
	}

	private async _getFirestore(): Promise<{ firestore: Firestore; sdk: FirestoreSdk }> {
		if (!this._firestorePromise) {
			this._firestorePromise = (async () => {
				const [appSdk, sdk] = await Promise.all([import('firebase/app'), import('firebase/firestore')]);
				const app = appSdk.getApps()[0] ?? appSdk.initializeApp(environment.firebase);
				return { firestore: sdk.getFirestore(app), sdk };
			})();
		}
		try {
			return await this._firestorePromise;
		} catch (error) {
			this._firestorePromise = null;
			throw error;
		}
	}
}
