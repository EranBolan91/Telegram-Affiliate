import { captionProblem } from './caption-check';

const source = 'בקבוק 710 מ״ל ב-50% הנחה\nרק $9.99, כ-33 ₪\nבהזנת קופון מוכר 2Q85HKNX\nמשלוח חינם מעל 49$';
const good = 'בקבוק ב-50% הנחה!\n9.99$ (כ-33 ש"ח)\nקופון: 2Q85HKNX\nמשלוח חינם מעל $49';

describe('captionProblem', () => {
  it('accepts a faithful rewrite, whichever side the currency sign is on', () => {
    expect(captionProblem(source, good)).toBeNull();
  });

  it.each([
    ['a changed price', good.replace('9.99', '8.99'), /not in the source: \$8\.99/],
    ['swapped currencies', good.replace('9.99$', '9.99 ₪'), /not in the source: ₪9\.99/],
    ['a missing price', good.replace('9.99$', 'מחיר טוב'), /missing price \$9\.99/],
    ['a changed coupon', good.replace('2Q85HKNX', '2Q85HKNK'), /missing coupon/],
    ['an invented discount', good.replace('50%', '70%'), /not in the source: %70/],
    ['an invented number', good + '\nאחריות 5 שנים', /number not in the source: 5/],
    ['a link', good + '\nhttps://x.example', /link/],
    ['another script', good + '\nотлично', /another language/],
    ['nothing', '  ', /empty/],
  ])('rejects %s', (_name, caption, problem) => {
    expect(captionProblem(source, caption)).toMatch(problem);
  });

  it('rejects a percentage from the ingredients presented as a discount', () => {
    const cream = 'קרם עם 60% אוריאה\nרק $4';
    expect(captionProblem(cream, 'קרם עם 60% אוריאה, רק $4')).toBeNull();
    expect(captionProblem(cream, 'הנחה של 60%! רק $4')).toBe('discount not in the source: 60%');
    expect(captionProblem('עכשיו עד 67% הנחה, 20$', 'הנחה של עד 67% - רק 20$')).toBeNull();
  });

  it('treats 1,299.00 and 1299 as the same price', () => {
    expect(captionProblem('מחיר 1,299.00 ₪', 'רק 1299 ₪')).toBeNull();
    expect(captionProblem('מחיר 1,299.00 ₪', 'רק 129 ₪')).toMatch(/₪129/);
  });
});
