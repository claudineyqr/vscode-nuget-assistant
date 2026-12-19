import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup, NonNullableFormBuilder, Validators } from '@angular/forms';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';

import { NuGetConfigSourceDialogComponent } from './nuget-config-source-dialog.component';

describe('NuGetConfigSourceDialogComponent', () => {
  let fixture: ComponentFixture<NuGetConfigSourceDialogComponent>;
  let component: NuGetConfigSourceDialogComponent;
  let form: FormGroup;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [NuGetConfigSourceDialogComponent],
    }).compileComponents();

    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    form = TestBed.inject(NonNullableFormBuilder).group({
      name: ['nuget.org', Validators.required],
      url: ['https://api.nuget.org/v3/index.json', Validators.required],
      enabled: [true],
      username: [''],
      password: [''],
      removeCredentials: [false],
    });

    fixture = TestBed.createComponent(NuGetConfigSourceDialogComponent);
    component = fixture.componentInstance;
    component.form = form;
    fixture.detectChanges();
  });

  it('displays the saved password and toggles password visibility', () => {
    form.get('password')?.setValue('saved-secret');
    component.hasPassword = true;
    fixture.detectChanges();

    const input = fixture.nativeElement.querySelector('#nuget-source-password') as HTMLInputElement;
    const toggle = fixture.nativeElement.querySelector('button[aria-pressed]') as HTMLButtonElement;

    expect(input.value).toBe('saved-secret');
    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    fixture.detectChanges();

    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    toggle.click();
    fixture.detectChanges();

    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('emits save on submit and cancel only through buttons', () => {
    const save = jest.fn();
    const cancel = jest.fn();
    component.saveSource.subscribe(save);
    component.cancelRequest.subscribe(cancel);

    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(save).toHaveBeenCalledTimes(1);

    fixture.nativeElement.querySelector('.fixed').click();
    expect(cancel).not.toHaveBeenCalled();

    fixture.nativeElement.querySelector('header button').click();
    fixture.nativeElement.querySelector('footer button[type="button"]').click();
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

