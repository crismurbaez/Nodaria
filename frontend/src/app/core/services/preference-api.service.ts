import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { MascotMode, UserPreference } from '../models/user-preference.model';

@Injectable({ providedIn: 'root' })
export class PreferenceApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${environment.apiUrl}/preferences`;

  getPreferences(): Observable<UserPreference> {
    return this.http.get<UserPreference>(this.baseUrl);
  }

  updateMascotMode(mascotMode: MascotMode): Observable<UserPreference> {
    return this.http.patch<UserPreference>(this.baseUrl, { mascotMode });
  }
}
