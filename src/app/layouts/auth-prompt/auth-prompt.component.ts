import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslateDirective, TranslateService } from '@wawjs/ngx-translate';
import { AuthPromptService } from '../../feature/auth-prompt/auth-prompt.service';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';

@Component({
	selector: 'app-auth-prompt',
	imports: [RouterLink, TranslateDirective],
	templateUrl: './auth-prompt.component.html',
	styleUrl: './auth-prompt.component.scss',
})
export class AuthPromptComponent {
	protected readonly prompt = inject(AuthPromptService);
	private readonly _auth = inject(FirebaseAuthService);
	private readonly _router = inject(Router);
	private readonly _translate = inject(TranslateService);
	protected readonly isConnectingGoogle = signal(false);
	protected readonly errorMessage = signal('');

	protected translateText(text: string): string {
		return this._translate.translate(text)();
	}

	protected async connectGoogle() {
		if (this.isConnectingGoogle()) return;
		this.isConnectingGoogle.set(true);
		this.errorMessage.set('');
		try {
			await this._auth.signInWithGoogle();
			const destination = this.prompt.reason() === 'history' ? '/history' : '/saved';
			this.prompt.close();
			await this._router.navigateByUrl(destination);
		} catch (error) {
			this.errorMessage.set(error instanceof Error ? error.message : 'Could not connect Google. Please try again.');
		} finally {
			this.isConnectingGoogle.set(false);
		}
	}

	protected closeFromBackdrop(event: MouseEvent) {
		if (event.target === event.currentTarget) {
			this.prompt.close();
		}
	}
}
