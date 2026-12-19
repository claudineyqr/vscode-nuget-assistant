import { WebviewLocationStrategy } from './webview-location.strategy';

describe('WebviewLocationStrategy', () => {
  it.each([
    ['packages', '/packages'],
    ['/configurations', '/configurations'],
    ['', '/'],
  ])('normalizes initial route %p to %p', (initialRoute, expectedPath) => {
    const strategy = new WebviewLocationStrategy(initialRoute);

    expect(strategy.path()).toBe(expectedPath);
  });

  it('updates path in memory on pushState and replaceState without mutating window.history', () => {
    const pushStateSpy = jest.spyOn(window.history, 'pushState');
    const replaceStateSpy = jest.spyOn(window.history, 'replaceState');
    const strategy = new WebviewLocationStrategy('packages');

    try {
      strategy.pushState({}, '', '/configurations');
      expect(strategy.path()).toBe('/configurations');

      strategy.pushState({}, '', '');
      expect(strategy.path()).toBe('/');

      strategy.replaceState({}, '', '/packages');
      expect(strategy.path()).toBe('/packages');

      strategy.replaceState({}, '', '');
      expect(strategy.path()).toBe('/');

      expect(pushStateSpy).not.toHaveBeenCalled();
      expect(replaceStateSpy).not.toHaveBeenCalled();
    } finally {
      pushStateSpy.mockRestore();
      replaceStateSpy.mockRestore();
    }
  });

  it('returns expected URL/base/state helpers and treats history navigation hooks as safe no-ops', () => {
    const strategy = new WebviewLocationStrategy('/packages');

    expect(strategy.prepareExternalUrl('/configurations')).toBe('/configurations');
    expect(strategy.getBaseHref()).toBe('');
    expect(strategy.getState()).toBeNull();

    expect(() => strategy.back()).not.toThrow();
    expect(() => strategy.forward()).not.toThrow();
    expect(() => strategy.onPopState()).not.toThrow();
    expect(strategy.path()).toBe('/packages');
  });
});
