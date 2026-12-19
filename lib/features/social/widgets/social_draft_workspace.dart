import 'dart:async';
import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../services/social_draft_service.dart';

class SocialDraftWorkspace extends StatefulWidget {
  const SocialDraftWorkspace({
    super.key,
    required this.uid,
    required this.brandName,
    required this.brandContext,
    this.gateway,
    this.session,
  });
  final String uid;
  final String brandName;
  final String brandContext;
  final SocialDraftGateway? gateway;
  final SocialDraftSession? session;

  @override
  State<SocialDraftWorkspace> createState() => _SocialDraftWorkspaceState();
}

abstract interface class SocialDraftSession {
  String? get currentUid;
  Stream<String?> get uidChanges;
}

class _FirebaseDraftSession implements SocialDraftSession {
  @override
  String? get currentUid => FirebaseAuth.instance.currentUser?.uid;

  @override
  Stream<String?> get uidChanges =>
      FirebaseAuth.instance.authStateChanges().map((user) => user?.uid);
}

class _SocialDraftWorkspaceState extends State<SocialDraftWorkspace> {
  static const _tones = ['friendly', 'professional', 'playful', 'promotional'];
  late final SocialDraftGateway _service = widget.gateway ?? SocialDraftService();
  late final SocialDraftSession _session = widget.session ?? _FirebaseDraftSession();
  final _editorAnchor = GlobalKey();
  final _captionAnchor = GlobalKey();
  final _brand = TextEditingController();
  final _context = TextEditingController();
  final _idea = TextEditingController();
  final _caption = TextEditingController();
  final _hashtags = TextEditingController();
  late final StreamSubscription<String?> _auth;
  String _tone = 'friendly';
  String _id = '';
  int _version = 0;
  bool _busy = false, _loaded = false, _enabled = false, _expired = false;
  int _remaining = 0;
  String? _message;
  String? _workingMessage;
  String? _requestId, _requestSignature;
  String _baseline = '';
  List<Map<String, dynamic>> _drafts = [];

  bool get _active => mounted && !_expired && _session.currentUid == widget.uid;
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
    _auth = _session.uidChanges.listen((uid) {
      if (mounted && uid != widget.uid) {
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

  void _showMessage(String message) {
    if (!_active) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(SnackBar(content: Text(message)));
  }

  void _reveal(GlobalKey key) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = key.currentContext;
      if (!_active || target == null) return;
      unawaited(Scrollable.ensureVisible(
        target,
        alignment: 0.08,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOut,
      ));
    });
  }

  Future<void> _run(Future<void> Function() operation, {String workingMessage = 'Loading drafts…'}) async {
    if (!_active || _busy) return;
    setState(() {
      _busy = true;
      _workingMessage = workingMessage;
      _message = null;
    });
    try {
      await operation();
    } catch (error) {
      if (_active) setState(() => _message = SocialDraftService.userMessage(error));
    } finally {
      if (_active) {
        setState(() {
          _busy = false;
          _workingMessage = null;
        });
        if (_message != null) _showMessage(_message!);
      }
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
    FocusScope.of(context).unfocus();
    setState(() {
      if (draft == null) {
        _newDraft();
        _message = 'New draft ready.';
      } else {
        _open(draft);
        _message = _caption.text.trim().isEmpty
            ? 'Draft opened. It has a saved idea but no caption yet.'
            : 'Draft opened. You can edit and save it again.';
      }
    });
    _showMessage(_message!);
    _reveal(_editorAnchor);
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
  }, workingMessage: 'Saving draft…');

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
    }, workingMessage: 'Deleting draft…');
  }

  Future<void> _generate() async {
    if (!_active || _busy) return;
    FocusScope.of(context).unfocus();
    if (_brand.text.trim().isEmpty || _idea.text.trim().isEmpty) {
      const message = 'Enter your brand name and what you want to promote.';
      setState(() => _message = message);
      _showMessage(message);
      return;
    }
    final signature = jsonEncode(_input);
    final checking = _requestSignature == signature && _requestId != null;
    if (!checking && (_caption.text.trim().isNotEmpty || _hashtags.text.trim().isNotEmpty) &&
        !await _confirm('Replace this caption?', 'AI will replace the current caption and hashtags. Review before saving.', 'Generate')) return;
    await _run(() async {
      if (_requestSignature != signature || _requestId == null) {
        _requestId = _newId();
        _requestSignature = signature;
      }
      final result = await _service.generate({..._input, 'requestId': _requestId});
      if (!_active) return;
      final remaining = result['remaining'];
      final status = result['status'];
      if (remaining is! num) {
        setState(() => _message = 'AI returned an incomplete response. Check this request again.');
        return;
      }
      if (status == 'completed') {
        final caption = result['caption'];
        final hashtags = result['hashtags'];
        if (caption is! String || caption.trim().isEmpty ||
            hashtags is! List || hashtags.any((tag) => tag is! String)) {
          setState(() {
            _remaining = remaining.toInt();
            _message = 'AI returned an incomplete caption. Check this request again.';
          });
          return;
        }
        setState(() {
          _remaining = remaining.toInt();
          _caption.text = caption;
          _hashtags.text = hashtags.join(' ');
          _requestId = null;
          _message = hashtags.isEmpty
              ? 'Caption ready. AI returned no usable hashtags; add your own before saving.'
              : 'Caption and hashtags ready. Review and save your draft.';
        });
        _reveal(_captionAnchor);
        return;
      }
      setState(() {
        _remaining = remaining.toInt();
        if (status == 'pending') {
          _message = 'Your caption is still being generated. Tap Check AI request in a moment; it will not use another attempt.';
        } else if (status == 'failed') {
          _requestId = null;
          _message = '${SocialDraftService.captionFailure(result['reason'])} This attempt was used.';
        } else {
          _message = 'AI returned an unexpected response. Check this request again.';
        }
      });
    }, workingMessage: checking ? 'Checking your AI request…' : 'Generating your caption and hashtags…');
  }

  Widget _field(TextEditingController controller, String label, int max, {int lines = 1}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(controller: controller, enabled: !_busy, maxLength: max, maxLines: lines,
      onChanged: (_) { if (_requestId != null && _active) setState(() {}); },
      decoration: InputDecoration(labelText: label, alignLabelWithHint: lines > 1, border: const OutlineInputBorder())),
  );

  @override
  Widget build(BuildContext context) {
    if (!_active) return const Text('Sign in again to access your drafts.');
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (!_loaded) ...[
        if (_busy) const LinearProgressIndicator(),
        if (_message != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(_message!)),
        const Text('Load your private draft workspace to get started.'),
        OutlinedButton.icon(onPressed: _busy ? null : _refresh, icon: const Icon(Icons.refresh), label: const Text('Load drafts')),
      ] else ...[
        Text(
          _version > 0 ? 'Editing saved draft' : 'New post draft',
          key: _editorAnchor,
          style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
        ),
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
        Text(
          _enabled
              ? '$_remaining AI attempts remaining · No AI credits deducted'
              : 'AI captions are disabled. You can still write and save drafts.',
          key: const ValueKey('caption-attempts'),
          style: Theme.of(context).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
        ),
        if (_enabled) const Text('Unsuccessful provider attempts also count.'),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: !_busy && _enabled && (_remaining > 0 || (_requestId != null && _requestSignature == jsonEncode(_input))) ? _generate : null,
          icon: const Icon(Icons.auto_awesome),
          label: Text(_workingMessage?.startsWith('Generating') == true
              ? 'Generating…'
              : _requestId != null && _requestSignature == jsonEncode(_input)
                  ? 'Check AI request'
                  : 'Generate AI caption & hashtags'),
        ),
        if (_busy) ...[
          const LinearProgressIndicator(),
          const SizedBox(height: 6),
          Text(_workingMessage ?? 'Please wait…'),
        ],
        if (_message != null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Text(_message!, key: const ValueKey('caption-status')),
          ),
        const SizedBox(height: 12),
        KeyedSubtree(key: _captionAnchor, child: _field(_caption, 'Caption', 1800, lines: 5)),
        _field(_hashtags, 'Hashtags (up to 5, separated by spaces)', 410, lines: 2),
        const Text('Review AI-generated text for accuracy. Nothing is published automatically.'),
        const SizedBox(height: 10),
        FilledButton.icon(onPressed: _busy ? null : _save, icon: const Icon(Icons.save_outlined), label: const Text('Save draft')),
        OutlinedButton.icon(onPressed: _busy ? null : () async {
          await Clipboard.setData(ClipboardData(text: [_caption.text.trim(), _hashtags.text.trim()].where((value) => value.isNotEmpty).join('\n\n')));
          if (_active) {
            setState(() => _message = 'Caption and hashtags copied.');
            _showMessage(_message!);
          }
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
            leading: Icon(_id == draft['id'] ? Icons.edit_note : Icons.description_outlined),
            title: Text((draft['idea'] as String).isNotEmpty ? draft['idea'] as String : draft['caption'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text('${draft['brandName']} · ${(draft['caption'] as String).trim().isEmpty ? 'Idea only — no caption' : 'Caption saved'}'),
            onTap: _busy ? null : () => _switchDraft(draft),
            trailing: IconButton(tooltip: 'Delete draft', onPressed: _busy ? null : () => _delete(draft), icon: const Icon(Icons.delete_outline)),
          ),
        const SizedBox(height: 8),
        const Text('Image creation and direct publishing will be added in a later pilot.'),
      ],
    ]);
  }
}
