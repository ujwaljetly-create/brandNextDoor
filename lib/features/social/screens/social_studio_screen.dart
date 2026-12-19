import 'package:flutter/material.dart';
import 'package:firebase_auth/firebase_auth.dart';
import '../services/social_connection_service.dart';

/// Private Instagram connection pilot. Publishing remains disabled.
class SocialStudioScreen extends StatefulWidget {
  const SocialStudioScreen({super.key});

  @override
  State<SocialStudioScreen> createState() => _SocialStudioScreenState();
}

class _SocialStudioScreenState extends State<SocialStudioScreen>
    with WidgetsBindingObserver {
  static const navy = Color(0xFF0C2430);
  static const gold = Color(0xFFC99245);
  static const cream = Color(0xFFF8F3EA);

  final _idea = TextEditingController();
  final _caption = TextEditingController();
  final _social = SocialConnectionService();
  bool _busy = false;
  bool _enabled = false;
  String? _error;
  String? _loadedUid;
  Map<String, dynamic>? _accountData;
  Map<String, dynamic>? _pending;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy || !mounted) return;
    final uid = FirebaseAuth.instance.currentUser?.uid;
    setState(() {
      _busy = true;
      _error = null;
      if (_loadedUid != uid) {
        _enabled = false;
        _accountData = null;
        _pending = null;
      }
    });
    try {
      await action();
    } catch (error) {
      if (mounted && FirebaseAuth.instance.currentUser?.uid == uid) {
        setState(() => _error = SocialConnectionService.userMessage(error));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _load() async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    final data = await _social.loadAccounts();
    if (!mounted || FirebaseAuth.instance.currentUser?.uid != uid) return;
    setState(() {
      _loadedUid = uid;
      _enabled = data['enabled'] == true;
      _accountData = data['account'] is Map
          ? Map<String, dynamic>.from(data['account'] as Map)
          : null;
      _pending = data['pending'] is Map
          ? Map<String, dynamic>.from(data['pending'] as Map)
          : null;
    });
  }

  Future<void> _refresh() => _run(_load);

  Future<void> _connect() => _run(() async {
        await _social.startInstagramConnection();
        await _load();
      });

  Future<void> _confirmAccount(String attemptId, String accountId, String username) async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Connect Instagram?'),
        content: Text('Connect @$username to your Brand Next Door account?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Connect')),
        ],
      ),
    );
    if (confirmed != true || !mounted || FirebaseAuth.instance.currentUser?.uid != uid) return;
    await _run(() async {
      await _social.confirm(attemptId, accountId);
      await _load();
    });
  }

  Future<void> _disconnect() async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Disconnect Instagram?'),
        content: const Text('This removes the saved connection from Brand Next Door. You can also remove the integration from your Meta business settings.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Disconnect')),
        ],
      ),
    );
    if (confirmed != true || !mounted || FirebaseAuth.instance.currentUser?.uid != uid) return;
    await _run(() async {
      await _social.disconnect();
      await _load();
    });
  }


  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _idea.dispose();
    _caption.dispose();
    super.dispose();
  }

  void _notReady(String feature) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('$feature will be available after secure Meta account integration.')),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: cream,
        appBar: AppBar(
          backgroundColor: cream,
          foregroundColor: navy,
          title: const Text('AI Social Studio', style: TextStyle(fontWeight: FontWeight.w800)),
        ),
        body: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            const Text('Grow your brand on social media',
                style: TextStyle(color: navy, fontSize: 23, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            const Text('Connect an Instagram professional account and prepare promotions for your brand. Facebook and publishing will follow.',
                style: TextStyle(color: Color(0xFF65727A))),
            const SizedBox(height: 22),
            _section('Your social accounts', [
              const ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.facebook, color: navy),
                title: Text('Facebook Page'),
                subtitle: Text('Coming soon'),
              ),
              ..._instagramConnection(),
            ]),
            const SizedBox(height: 20),
            _section('Post workspace', [
              const Padding(
                padding: EdgeInsets.only(bottom: 12),
                child: Text('Start drafting a promotion. AI generation and publishing will be enabled after backend integration.',
                    style: TextStyle(color: Color(0xFF65727A))),
              ),
              TextField(
                controller: _idea,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'What would you like to promote?',
                  hintText: 'e.g. New handmade candles available this weekend',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: () => _notReady('AI post generation'),
                icon: const Icon(Icons.auto_awesome),
                label: const Text('Generate with AI — coming soon'),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _caption,
                maxLines: 5,
                decoration: const InputDecoration(
                  labelText: 'Caption draft',
                  hintText: 'Write your caption here',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: null,
                icon: const Icon(Icons.send_outlined),
                label: const Text('Publishing — coming soon'),
              ),
              const SizedBox(height: 6),
              const Text('Drafts are not saved yet. Publishing is not enabled in this pilot.',
                  style: TextStyle(fontSize: 12, color: Color(0xFF65727A))),
            ]),
            const SizedBox(height: 20),
            _section('Engagement', [
              const ListTile(
                leading: Icon(Icons.insights_outlined, color: gold),
                title: Text('Likes, comments and insights'),
                subtitle: Text('Engagement data will appear after accounts are connected and permissions are approved.'),
              ),
            ]),
          ],
        ),
      );

  Widget _section(String title, List<Widget> children) => Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: const Color(0xFFE6DED2)),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(title, style: const TextStyle(color: navy, fontSize: 18, fontWeight: FontWeight.w800)),
          const SizedBox(height: 14),
          ...children,
        ]),
      );

  List<Widget> _instagramConnection() {
    final sameUser = _loadedUid == FirebaseAuth.instance.currentUser?.uid;
    final account = sameUser ? _accountData : null;
    final pending = sameUser ? _pending : null;
    final enabled = sameUser && _enabled;
    final username = account?['username'] as String?;
    final pendingAccounts = pending?['accounts'];
    final attemptId = pending?['attemptId'];
    final message = pending?['message'];
    return [
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.camera_alt_outlined, color: navy),
        title: const Text('Instagram professional'),
        subtitle: Text(username != null ? 'Connected as @$username' : 'Not connected'),
        trailing: username != null
            ? TextButton(onPressed: _busy ? null : _disconnect, child: const Text('Disconnect'))
            : enabled
                ? TextButton(onPressed: _busy ? null : _connect, child: Text(pending == null ? 'Connect' : 'Start again'))
                : null,
      ),
      if (_busy) const LinearProgressIndicator(),
      if (_error != null)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        ),
      if (!enabled && !_busy && _error == null)
        const Text('Account connections are currently available to selected testers only.'),
      if (enabled && message is String && message.isNotEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Text(message),
        ),
      if (enabled && attemptId is String && pendingAccounts is List)
        for (final item in pendingAccounts)
          if (item is Map && item['id'] is String && item['username'] is String)
            OutlinedButton(
              onPressed: _busy ? null : () => _confirmAccount(attemptId, item['id'] as String, item['username'] as String),
              child: Text("Confirm @${item['username']}"),
            ),
      Align(
        alignment: Alignment.centerRight,
        child: TextButton.icon(
          onPressed: _busy ? null : _refresh,
          icon: const Icon(Icons.refresh),
          label: const Text('Refresh connection'),
        ),
      ),
    ];
  }
}
