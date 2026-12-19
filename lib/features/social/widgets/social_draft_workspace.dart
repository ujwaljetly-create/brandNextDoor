import 'dart:async';
import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../services/social_draft_service.dart';

class SocialDraftWorkspace extends StatefulWidget {
  const SocialDraftWorkspace({super.key, required this.uid, required this.brandName, required this.brandContext});
  final String uid;
  final String brandName;
  final String brandContext;

  @override
  State<SocialDraftWorkspace> createState() => _SocialDraftWorkspaceState();
}

class _SocialDraftWorkspaceState extends State<SocialDraftWorkspace> {
  static const _tones = ['friendly', 'professional', 'playful', 'promotional'];
  final _service = SocialDraftService();
  final _brand = TextEditingController();
  final _context = TextEditingController();
  final _idea = TextEditingController();
  final _caption = TextEditingController();
  final _hashtags = TextEditingController();
  late final StreamSubscription<User?> _auth;
  String _tone = 'friendly';
  String _id = '';
  int _version = 0;
  bool _busy = false, _loaded = false, _enabled = false, _expired = false;
  int _remaining = 0;
  String? _message;
  String? _requestId, _requestSignature;
  String _baseline = '';
  List<Map<String, dynamic>> _drafts = [];

  bool get _active => mounted && !_expired && FirebaseAuth.instance.currentUser?.uid == widget.uid;
  String _newId() => const Uuid().v4().replaceAll('-', '');
  String _limit(String value, int limit) => value.length <= limit ? value : value.substring(0, limit);
  List<String> get _tags => _hashtags.text.trim().split(RegExp(r'\s+')).where((value) => value.isNotEmpty).toList();
  Map<String, dynamic> get _input => {
    'brandName': _brand.text.trim(), 'brandContext': _context.text.trim(),
    'idea': _idea.text.trim(), 'tone': _tone,
  };
  Map<String, dynamic> get _fields => {..._input, 'caption': _caption.text.trim(), 'hashtags': _tags};
  bool get _dirty => jsonEncode(_fields) != _baseline;

  @override
  void initState() {
    super.initState();
    _newDraft();
    _auth = FirebaseAuth.instance.authStateChanges().listen((user) {
      if (mounted && user?.uid != widget.uid) {
        setState(() {
          _expired = true;
          _drafts = [];
          _brand.clear(); _context.clear(); _idea.clear(); _caption.clear(); _hashtags.clear();
        });
      }
    });
    _refresh();
  }

  @override
  void dispose() {
    _auth.cancel();
    for (final controller in [_brand, _context, _idea, _caption, _hashtags]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _newDraft() {
    _id = _newId();
    _version = 0;
    _brand.text = _limit(widget.brandName, 100);
    _context.text = _limit(widget.brandContext, 700);
    _idea.clear(); _caption.clear(); _hashtags.clear();
    _tone = 'friendly';
    _requestId = null; _requestSignature = null;
    _baseline = jsonEncode(_fields);
    _message = null;
  }

  void _open(Map<String, dynamic> draft) {
    _id = draft['id'] as String;
    _version = (draft['version'] as num).toInt();
    _brand.text = draft['brandName'] as String;
    _context.text = draft['brandContext'] as String;
    _idea.text = draft['idea'] as String;
    _tone = draft['tone'] as String;
    _caption.text = draft['caption'] as String;
    _hashtags.text = (draft['hashtags'] as List).join(' ');
    _requestId = null; _requestSignature = null;
    _baseline = jsonEncode(_fields);
    _message = null;
  }

  void _apply(Map<String, dynamic> data) {
    _drafts = (data['drafts'] as List).map((item) => Map<String, dynamic>.from(item as Map)).toList();
    _enabled = data['captionEnabled'] == true;
    _remaining = (data['remaining'] as num).toInt();
    _loaded = true;
  }

  Future<void> _run(Future<void> Function() operation) async {
    if (!_active || _busy) return;
    setState(() { _busy = true; _message = null; });
    try {
      await operation();
    } catch (error) {
      if (_active) setState(() => _message = SocialDraftService.userMessage(error));
    } finally {
      if (_active) setState(() => _busy = false);
    }
  }

  Future<void> _refresh() => _run(() async {
    final data = await _service.manage({'action': 'list'});
    if (_active) setState(() => _apply(data));
  });

  Future<bool> _confirm(String title, String content, String action) async {
    final answer = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
      title: Text(title), content: Text(content), actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(action)),
      ],
    ));
    return answer == true && _active && !_busy;
  }

  Future<void> _switchDraft(Map<String, dynamic>? draft) async {
    if (_dirty && !await _confirm('Discard unsaved edits?', 'Your saved drafts will not be affected.', 'Discard')) return;
    if (!_active || _busy) return;
    setState(() { if (draft == null) { _newDraft(); } else { _open(draft); } });
  }

  Future<void> _save() => _run(() async {
    if (_brand.text.trim().isEmpty || (_idea.text.trim().isEmpty && _caption.text.trim().isEmpty)) {
      setState(() => _message = 'Enter a brand name and a post idea or caption.');
      return;
    }
    if (_tags.length > 5) {
      setState(() => _message = 'Enter up to five hashtags, separated by spaces.');
      return;
    }
    final result = await _service.manage({'action': 'save', 'id': _id, 'expectedVersion': _version, ..._fields});
    if (!_active) return;
    setState(() {
      _apply(result);
      final saved = _drafts.firstWhere((draft) => draft['id'] == _id);
      _open(saved);
      _message = 'Draft saved.';
    });
  });

  Future<void> _delete(Map<String, dynamic> draft) async {
    if (!await _confirm('Delete this draft?', 'This permanently removes the saved draft.', 'Delete')) return;
    await _run(() async {
      final result = await _service.manage({'action': 'delete', 'id': draft['id'], 'expectedVersion': draft['version']});
      if (!_active) return;
      setState(() {
        _apply(result);
        if (_id == draft['id']) _newDraft();
        _message = 'Draft deleted.';
      });
    });
  }

  Future<void> _generate() async {
    if (_brand.text.trim().isEmpty || _idea.text.trim().isEmpty) {
      setState(() => _message = 'Enter your brand name and what you want to promote.');
      return;
    }
    if ((_caption.text.trim().isNotEmpty || _hashtags.text.trim().isNotEmpty) &&
        !await _confirm('Replace this caption?', 'AI will replace the current caption and hashtags. Review before saving.', 'Generate')) return;
    await _run(() async {
      final signature = jsonEncode(_input);
      if (_requestSignature != signature || _requestId == null) {
        _requestId = _newId();
        _requestSignature = signature;
      }
      final result = await _service.generate({..._input, 'requestId': _requestId});
      if (!_active) return;
      setState(() {
        _remaining = (result['remaining'] as num).toInt();
        switch (result['status']) {
          case 'completed':
            _caption.text = result['caption'] as String;
            _hashtags.text = (result['hashtags'] as List).join(' ');
            _requestId = null;
            _message = 'Caption ready. Review the facts and edit before saving.';
            break;
          case 'pending':
            _message = 'Your caption is still being generated. Try again shortly to check this request.';
            break;
          default:
            _requestId = null;
            _message = 'We could not generate a caption. This attempt was used; you can edit your draft manually.';
        }
      });
    });
  }

  Widget _field(TextEditingController controller, String label, int max, {int lines = 1}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(controller: controller, enabled: !_busy, maxLength: max, maxLines: lines,
      decoration: InputDecoration(labelText: label, alignLabelWithHint: lines > 1, border: const OutlineInputBorder())),
  );

  @override
  Widget build(BuildContext context) {
    if (!_active) return const Text('Sign in again to access your drafts.');
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (_busy) const LinearProgressIndicator(),
      if (_message != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(_message!)),
      if (!_loaded) ...[
        const Text('Load your private draft workspace to get started.'),
        OutlinedButton.icon(onPressed: _busy ? null : _refresh, icon: const Icon(Icons.refresh), label: const Text('Load drafts')),
      ] else ...[
        Text(_enabled
            ? 'Private pilot: $_remaining AI caption attempts left. No AI credits are deducted; unsuccessful provider attempts also count.'
            : 'AI captions are disabled. You can still write and save your drafts.'),
        const SizedBox(height: 8),
        const Text('Generating sends the brand details and post idea to the AI provider. Do not include sensitive or customer information.'),
        const SizedBox(height: 12),
        _field(_brand, 'Brand name', 100),
        _field(_context, 'Brand details (optional)', 700, lines: 2),
        DropdownButtonFormField<String>(
          initialValue: _tone,
          key: ValueKey('tone-$_id-$_tone'),
          decoration: const InputDecoration(labelText: 'Tone', border: OutlineInputBorder()),
          items: [for (final tone in _tones) DropdownMenuItem(value: tone, child: Text(tone[0].toUpperCase() + tone.substring(1)))],
          onChanged: _busy ? null : (value) { if (value != null) setState(() => _tone = value); },
        ),
        const SizedBox(height: 12),
        _field(_idea, 'What would you like to promote?', 1200, lines: 3),
        OutlinedButton.icon(
          onPressed: !_busy && _enabled && (_remaining > 0 || _requestId != null) ? _generate : null,
          icon: const Icon(Icons.auto_awesome), label: const Text('Generate AI caption & hashtags'),
        ),
        const SizedBox(height: 12),
        _field(_caption, 'Caption', 1800, lines: 5),
        _field(_hashtags, 'Hashtags (up to 5, separated by spaces)', 410, lines: 2),
        const Text('Review AI-generated text for accuracy. Nothing is published automatically.'),
        const SizedBox(height: 10),
        FilledButton.icon(onPressed: _busy ? null : _save, icon: const Icon(Icons.save_outlined), label: const Text('Save draft')),
        OutlinedButton.icon(onPressed: _busy ? null : () async {
          await Clipboard.setData(ClipboardData(text: [_caption.text.trim(), _hashtags.text.trim()].where((value) => value.isNotEmpty).join('\n\n')));
          if (_active) setState(() => _message = 'Caption and hashtags copied.');
        }, icon: const Icon(Icons.copy), label: const Text('Copy caption & hashtags')),
        const SizedBox(height: 14),
        Row(children: [
          const Expanded(child: Text('Saved drafts', style: TextStyle(fontWeight: FontWeight.bold))),
          IconButton(tooltip: 'Refresh drafts', onPressed: _busy ? null : _refresh, icon: const Icon(Icons.refresh)),
          TextButton(onPressed: _busy ? null : () => _switchDraft(null), child: const Text('New draft')),
        ]),
        if (_drafts.isEmpty) const Text('No saved drafts yet.'),
        for (final draft in _drafts)
          ListTile(
            contentPadding: EdgeInsets.zero,
            selected: _id == draft['id'],
            title: Text((draft['idea'] as String).isNotEmpty ? draft['idea'] as String : draft['caption'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text(draft['brandName'] as String),
            onTap: _busy ? null : () => _switchDraft(draft),
            trailing: IconButton(tooltip: 'Delete draft', onPressed: _busy ? null : () => _delete(draft), icon: const Icon(Icons.delete_outline)),
          ),
        const SizedBox(height: 8),
        const Text('Image creation and direct publishing will be added in a later pilot.'),
      ],
    ]);
  }
}
