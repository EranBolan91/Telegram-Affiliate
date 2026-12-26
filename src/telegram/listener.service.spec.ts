import { ListenerService } from './listener.service';

describe('ListenerService.parseSource', () => {
  it('reads usernames with or without @ and t.me/', () => {
    expect(ListenerService.parseSource('found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
    expect(ListenerService.parseSource('@found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
    expect(ListenerService.parseSource('https://t.me/found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
  });

  it('reads private invite links in both formats', () => {
    expect(ListenerService.parseSource('https://t.me/+AbC_12-x')).toEqual({ kind: 'invite', hash: 'AbC_12-x' });
    expect(ListenerService.parseSource('t.me/joinchat/AbC12')).toEqual({ kind: 'invite', hash: 'AbC12' });
  });

  it('reads channel ids with or without the -100 prefix', () => {
    expect(ListenerService.parseSource('2004442560')).toEqual({ kind: 'id', id: '-1002004442560' });
    expect(ListenerService.parseSource('-1002004442560')).toEqual({ kind: 'id', id: '-1002004442560' });
  });
});
