import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import '../services/facebook_page_connection_service.dart';
import '../services/social_connection_service.dart';

/// Independent Page connection pilot: does not change Instagram's account or
/// enable Facebook publishing until the corresponding backend is implemented.
class FacebookPageConnectionCard extends StatefulWidget {
  const FacebookPageConnectionCard({super.key});

  @override
  State<FacebookPageConnectionCard> createState() => _FacebookPageConnectionCardState();
}

class _FacebookPageConnectionCardState extends State<FacebookPageConnectionCard>
    with WidgetsBindingObserver {
  final _service = FacebookPageConnectionService();
  StreamSubscription<User?>? _authSubscription;
  String? _uid;
  int _epoch = 0;
  bool _enabled = false;
  bool _busy = false;
  String? _error;
  Map<String, dynamic>? _page;
  Map<String, dynamic>? _pending;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _uid = FirebaseAuth.instance.currentUser?.uid;
    _authSubscription = FirebaseAuth.instance.authStateChanges().listen((user) {
      if (!mounted || user?.uid == _uid) return;
      setState(() {
        _uid = user?.uid;
        _epoch++;
        _busy = false;
        _enabled = false;
        _page = null;
        _pending = null;
        _error = null;
      });
      _refresh();
    });
    _refresh();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  bool _current(int epoch, String uid) =>
      mounted && _epoch == epoch && _uid == uid &&
      FirebaseAuth.instance.currentUser?.uid == uid;

  Future<void> _run([Future<void> Function()? action]) async {
    final uid = _uid;
    final epoch = _epoch;
    if (_busy || uid == null || !_current(epoch, uid)) return;
    setState(() { _busy = true; _error = null; });
    try {
      if (action != null) await action();
      if (!_current(epoch, uid)) return;
      final result = await _service.load();
      if (!_current(epoch, uid)) return;
      setState(() {
        _enabled = result['enabled'] == true;
        _page = _enabled && result['account'] is Map
            ? Map<String, dynamic>.from(result['account'] as Map)
            : null;
        _pending = _enabled && result['pending'] is Map
            ? Map<String, dynamic>.from(result['pending'] as Map)
            : null;
      });
    } catch (error) {
      if (_current(epoch, uid)) {
        setState(() => _error = SocialConnectionService.userMessage(error));
      }
    } finally {
      if (_current(epoch, uid)) setState(() => _busy = false);
    }
  }

  Future<void> _refresh() => _run();

  Future<void> _confirm(String attemptId, String pageId, String name) async {
    final uid = _uid;
    final epoch = _epoch;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Connect Facebook Page?'),
        content: Text('Connect $name to your Brand Next Door account?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Connect')),
        ],
      ),
    );
    if (confirmed == true && uid != null && _current(epoch, uid)) {
      await _run(() => _service.confirm(attemptId, pageId));
    }
  }

  Future<void> _disconnect() async {
    final uid = _uid;
    final epoch = _epoch;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Disconnect Facebook Page?'),
        content: const Text('This removes the saved Page connection from Brand Next Door. You can also revoke access from your Meta business settings.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Disconnect')),
        ],
      ),
    );
    if (confirmed == true && uid != null && _current(epoch, uid)) {
      await _run(_service.disconnect);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sameUser = _uid != null && _uid == FirebaseAuth.instance.currentUser?.uid;
    final enabled = sameUser && _enabled;
    final name = enabled ? _page?['name'] as String? : null;
    final pending = enabled ? _pending : null;
    final attemptId = pending?['attemptId'];
    final accounts = pending?['accounts'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.facebook, color: Color(0xFF0C2430)),
          title: const Text('Facebook Page'),
          subtitle: Text(name != null ? 'Connected to $name' :
              enabled ? 'Connect a Page you manage' : 'Private testing only'),
          trailing: name != null
              ? TextButton(onPressed: _busy ? null : _disconnect, child: const Text('Disconnect'))
              : enabled
                  ? TextButton(onPressed: _busy ? null : () => _run(_service.start),
                      child: Text(pending == null ? 'Connect' : 'Start again'))
                  : null,
        ),
        if (_busy) const LinearProgressIndicator(),
        if (sameUser && _error != null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          ),
        if (pending?['message'] is String)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Text(pending!['message'] as String),
          ),
        if (attemptId is String && accounts is List)
          for (final item in accounts)
            if (item is Map && item['id'] is String && item['name'] is String)
              OutlinedButton(
                onPressed: _busy ? null : () => _confirm(attemptId, item['id'] as String, item['name'] as String),
                child: Text("Confirm ${item['name']}"),
              ),
        if (name != null) const Text('Page connected. Facebook publishing is not enabled yet.'),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: _busy || !sameUser ? null : _refresh,
            icon: const Icon(Icons.refresh),
            label: const Text('Refresh Facebook'),
          ),
        ),
        const Divider(),
      ],
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _authSubscription?.cancel();
    super.dispose();
  }
}
