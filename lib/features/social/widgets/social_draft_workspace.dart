import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../services/social_draft_service.dart';
import '../services/social_image_service.dart';
import '../services/social_publish_service.dart';

class SocialDraftWorkspace extends StatefulWidget {
  const SocialDraftWorkspace({
    super.key,
    required this.uid,
    required this.brandName,
    required this.brandContext,
    this.gateway,
    this.imageGateway,
    this.publishGateway,
    this.session,
  });
  final String uid;
  final String brandName;
  final String brandContext;
  final SocialDraftGateway? gateway;
  final SocialImageGateway? imageGateway;
  final SocialPublishGateway? publishGateway;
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
  final _imageAnchor = GlobalKey();
  late final SocialImageGateway? _imageService =
      widget.imageGateway ?? (widget.gateway == null ? SocialImageService() : null);
  late final SocialPublishGateway? _publishService =
      widget.publishGateway ?? (widget.gateway == null ? SocialPublishService() : null);
  Map<String, dynamic>? _publishStatus;
  bool _publishLoading = false;
  int _publishLoadSeq = 0;
  String? _publishMessage;
  final _visualBrief = TextEditingController();
  String? _imageId, _imageRequestId, _imageSignature, _imageMessage;
  Uint8List? _imageBytes;
  int _imageRemaining = 0;
  bool _imageEnabled = false, _imageStatusLoaded = false, _imageStatusBusy = false, _imageLoading = false;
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
  Map<String, dynamic> get _imageInput => {
    'brandName': _brand.text.trim(), 'brandContext': _context.text.trim(),
    'idea': _idea.text.trim(), 'visualBrief': _visualBrief.text.trim(),
  };
  Map<String, dynamic> get _fields => {
    ..._input, 'caption': _caption.text.trim(), 'hashtags': _tags,
    'imageId': _imageId, 'visualBrief': _visualBrief.text.trim(),
  };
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
          _brand.clear(); _context.clear(); _idea.clear(); _caption.clear(); _hashtags.clear(); _visualBrief.clear();
          _imageId = null; _imageBytes = null; _imageRequestId = null;
          _publishStatus = null; _publishMessage = null; _publishLoadSeq++;
        });
      }
    });
    _refresh();
    if (_imageService != null) _loadImageStatus();
  }

  @override
  void dispose() {
    _auth.cancel();
    for (final controller in [_brand, _context, _idea, _caption, _hashtags, _visualBrief]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _newDraft() {
    _id = _newId();
    _version = 0;
    _clearPublishStatus();
    _brand.text = _limit(widget.brandName, 100);
    _context.text = _limit(widget.brandContext, 700);
    _idea.clear(); _caption.clear(); _hashtags.clear();
    _tone = 'friendly';
    _visualBrief.clear(); _imageId = null; _imageBytes = null; _imageLoading = false;
    _imageRequestId = null; _imageSignature = null; _imageMessage = null;
    _requestId = null; _requestSignature = null;
    _baseline = jsonEncode(_fields);
    _message = null;
  }

  void _open(Map<String, dynamic> draft) {
    _id = draft['id'] as String;
    _version = (draft['version'] as num).toInt();
    _clearPublishStatus();
    _brand.text = draft['brandName'] as String;
    _context.text = draft['brandContext'] as String;
    _idea.text = draft['idea'] as String;
    _tone = draft['tone'] as String;
    _caption.text = draft['caption'] as String;
    _hashtags.text = (draft['hashtags'] as List).join(' ');
    final selectedImage = draft['imageId'] as String?;
    if (selectedImage != _imageId) _imageBytes = null;
    _imageLoading = false;
    _imageId = selectedImage;
    _visualBrief.text = draft['visualBrief'] as String? ?? '';
    _imageRequestId = null; _imageSignature = null; _imageMessage = null;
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
    if (_version > 0) await _refreshPublishStatus();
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
    if (_imageId != null && _imageBytes == null) await _loadSavedImage();
    if (_version > 0) await _refreshPublishStatus();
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
      if (saved['imageId'] != _imageId ||
          (saved['visualBrief'] ?? '') != _visualBrief.text.trim()) {
        _version = (saved['version'] as num).toInt();
        _message = 'Text draft saved, but image details were not saved. Update the draft service and save again.';
        return;
      }
      _open(saved);
      _message = 'Draft saved.';
    });
    if (_imageId != null && _imageBytes == null) await _loadSavedImage();
    await _refreshPublishStatus();
  }, workingMessage: 'Saving draft…');

  Future<void> _delete(Map<String, dynamic> draft) async {
    if (!await _confirm('Delete this draft?', 'This permanently removes the saved draft, not any post already published on Instagram.', 'Delete')) return;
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

  Future<void> _loadImageStatus() async {
    final service = _imageService;
    if (service == null || !_active || _imageStatusBusy) return;
    setState(() => _imageStatusBusy = true);
    try {
      final result = await service.read({'action': 'status'});
      if (!_active) return;
      setState(() {
        _imageEnabled = result['enabled'] == true;
        _imageRemaining = (result['remaining'] as num).toInt();
        _imageStatusLoaded = true;
        _imageMessage = null;
      });
    } catch (_) {
      if (_active) setState(() {
        _imageEnabled = false;
        _imageMessage = 'Unable to load the image service. Check your connection and try again.';
      });
    } finally {
      if (_active) setState(() => _imageStatusBusy = false);
    }
  }

  Uint8List _decodeImage(Object? value) {
    if (value is! String || value.isEmpty || value.length > 850000) {
      throw const FormatException('Invalid image');
    }
    final bytes = base64Decode(value);
    if (bytes.length < 4 || bytes[0] != 255 || bytes[1] != 216) {
      throw const FormatException('Invalid JPEG');
    }
    return bytes;
  }

  Future<void> _loadSavedImage() async {
    final service = _imageService;
    final selected = _imageId;
    final draft = _id;
    if (service == null || selected == null || !_active || _imageLoading) return;
    setState(() => _imageLoading = true);
    try {
      final result = await service.read({'action': 'get', 'imageId': selected});
      if (!_active || _id != draft || _imageId != selected) return;
      final bytes = _decodeImage(result['imageBase64']);
      if (result['imageId'] != selected) throw const FormatException('Wrong image');
      setState(() {
        _imageBytes = bytes;
        _imageMessage = null;
        _imageEnabled = result['enabled'] == true;
        _imageRemaining = (result['remaining'] as num).toInt();
        _imageStatusLoaded = true;
      });
    } catch (_) {
      if (_active && _id == draft && _imageId == selected) {
        setState(() => _imageMessage = 'Saved image could not be loaded. Retry without spending an attempt.');
      }
    } finally {
      if (_active && _id == draft && _imageId == selected) setState(() => _imageLoading = false);
    }
  }

  Future<void> _generateImage() async {
    final service = _imageService;
    if (service == null || !_active || _busy || !_imageEnabled) return;
    FocusScope.of(context).unfocus();
    if (_brand.text.trim().isEmpty || _idea.text.trim().isEmpty) {
      setState(() => _imageMessage = 'Enter your brand name and post idea before generating an image.');
      _showMessage(_imageMessage!);
      return;
    }
    final signature = jsonEncode(_imageInput);
    final checking = _imageRequestId != null && _imageSignature == signature;
    if (!checking && !await _confirm(
      _imageId == null ? 'Generate marketing image?' : 'Replace marketing image?',
      'This uses one private image attempt, even if the provider fails. No AI wallet credits are deducted.',
      'Generate image',
    )) return;
    await _run(() async {
      if (!checking) {
        _imageRequestId = _newId();
        _imageSignature = signature;
      }
      setState(() => _imageMessage = null);
      try {
        final result = await service.generate({..._imageInput, 'requestId': _imageRequestId});
        if (!_active) return;
        final left = result['remaining'];
        if (left is! num) throw const FormatException('Invalid image result');
        final status = result['status'];
        if (status == 'completed') {
          final imageId = result['imageId'];
          if (imageId != _imageRequestId) throw const FormatException('Wrong image');
          final bytes = _decodeImage(result['imageBase64']);
          setState(() {
            _imageId = imageId as String;
            _imageBytes = bytes;
            _imageRemaining = left.toInt();
            _imageRequestId = null;
            _imageLoading = false;
            _imageMessage = 'Image ready. Review and save your draft.';
          });
          _reveal(_imageAnchor);
        } else {
          setState(() {
            _imageRemaining = left.toInt();
            if (status == 'failed') {
              _imageRequestId = null;
              _imageMessage = '${SocialImageService.failureMessage(result['reason'])} This attempt was used.';
            } else {
              _imageMessage = 'Image is not ready yet. Tap Check image request to retry without another attempt.';
            }
          });
        }
      } catch (error) {
        if (_active) setState(() => _imageMessage = SocialDraftService.userMessage(error) + ' Check the same image request before starting another.');
      }
      if (_active && _imageMessage != null) _showMessage(_imageMessage!);
    }, workingMessage: checking ? 'Checking image request…' : 'Generating marketing image…');
  }

  Future<void> _removeImage() async {
    if (!await _confirm('Remove image from this draft?', 'The caption will stay. Removing an image does not restore an AI attempt.', 'Remove')) return;
    setState(() {
      _imageId = null; _imageBytes = null; _imageLoading = false;
      _imageRequestId = null; _imageSignature = null;
      _imageMessage = 'Image removed from the editor. Save draft to keep this change.';
    });
  }

  Future<void> _previewPost() async {
    if (!_active || _busy) return;
    FocusScope.of(context).unfocus();
    if (_imageId != null && _imageBytes == null) {
      await _loadSavedImage();
      if (!_active || _imageBytes == null) return;
    }
    if (!_active) return;
    final footer = _publishStatus?['postFooter'];
    await showDialog<void>(context: context, builder: (context) => StreamBuilder<String?>(
      stream: _session.uidChanges,
      initialData: _session.currentUid,
      builder: (context, snapshot) => AlertDialog(
        title: const Text('Social post preview'),
        content: snapshot.data != widget.uid || !_active
            ? const Text('Sign in again to view your post.')
            : SizedBox(width: 320, child: SingleChildScrollView(child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Row(children: [
                  const CircleAvatar(child: Icon(Icons.storefront_outlined)),
                  const SizedBox(width: 10),
                  Expanded(child: Text(_brand.text.trim().isEmpty ? 'Your brand' : _brand.text.trim(), style: const TextStyle(fontWeight: FontWeight.bold))),
                ]),
                const SizedBox(height: 12),
                if (_imageBytes != null)
                  AspectRatio(aspectRatio: 1, child: ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(_imageBytes!, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const Center(child: Text('Image could not be displayed.')))))
                else
                  Container(width: double.infinity, padding: const EdgeInsets.all(20), decoration: BoxDecoration(color: Colors.grey.shade100, borderRadius: BorderRadius.circular(10)), child: const Center(child: Text('No image attached'))),
                const SizedBox(height: 12),
                Text(_caption.text.trim().isEmpty ? 'No caption yet' : _caption.text.trim()),
                if (_tags.isNotEmpty) ...[const SizedBox(height: 8), Text(_tags.join(' '), style: TextStyle(color: Theme.of(context).colorScheme.primary))],
                const SizedBox(height: 12),
                if (_imageBytes != null) const Text('AI-generated illustration.'),
                if (_imageBytes != null && footer is String && footer.isNotEmpty) ...[
                  const SizedBox(height: 12), Text(footer),
                ] else if (_imageBytes != null && _version == 0)
                  const Text('Save your draft to see any app link included in the final publishing review.', style: TextStyle(fontSize: 12)),
                const SizedBox(height: 8),
                const Text('Preview only — this view does not publish. Review the AI image and text for accuracy.', style: TextStyle(fontSize: 12)),
              ]))),
        actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('Close'))],
      ),
    ));
  }

  Widget _imageSection() {
    final checking = _imageRequestId != null && _imageSignature == jsonEncode(_imageInput);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const Divider(height: 28),
      Text('Marketing image', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 6),
      const Text('Create an AI illustration using your brand details and post idea. Describe the colours, mood and product in the visual direction.'),
      const SizedBox(height: 12),
      _field(_visualBrief, 'Visual direction (optional)', 600, lines: 3),
      if (_imageStatusBusy) const LinearProgressIndicator(),
      if (_imageStatusLoaded) Text(_imageEnabled
          ? '$_imageRemaining image attempt${_imageRemaining == 1 ? '' : 's'} remaining · No AI credits deducted'
          : 'Image generation is disabled for this pilot.'),
      if ((!_imageStatusLoaded || !_imageEnabled) && !_imageStatusBusy)
        TextButton.icon(onPressed: _busy ? null : _loadImageStatus, icon: const Icon(Icons.refresh), label: const Text('Check image service')),
      if (_imageStatusLoaded && _imageEnabled) OutlinedButton.icon(
        onPressed: !_busy && !_imageLoading && (_imageRemaining > 0 || checking) ? _generateImage : null,
        icon: const Icon(Icons.image_outlined),
        label: Text(checking ? 'Check image request' : 'Generate marketing image'),
      ),
      if (_busy && (_workingMessage?.contains('image') ?? false)) ...[
        const LinearProgressIndicator(),
        Text(_workingMessage!),
      ],
      if (_imageMessage != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(_imageMessage!, key: const ValueKey('image-status'))),
      if (_imageLoading) const LinearProgressIndicator(),
      if (_imageBytes != null)
        KeyedSubtree(key: _imageAnchor, child: AspectRatio(aspectRatio: 1, child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Image.memory(_imageBytes!, fit: BoxFit.contain, gaplessPlayback: false, errorBuilder: (_, __, ___) => const Center(child: Text('Image could not be displayed.'))),
        ))),
      if (_imageId != null && _imageBytes == null && !_imageLoading)
        OutlinedButton.icon(onPressed: _busy ? null : _loadSavedImage, icon: const Icon(Icons.refresh), label: const Text('Load saved image')),
      if (_imageId != null)
        TextButton.icon(onPressed: _busy ? null : _removeImage, icon: const Icon(Icons.close), label: const Text('Remove image')),
      if (_imageId != null) const Text('AI-generated illustration. Verify that it represents your brand accurately before sharing.'),
      const SizedBox(height: 10),
      OutlinedButton.icon(onPressed: _busy || _imageLoading ? null : _previewPost, icon: const Icon(Icons.visibility_outlined), label: const Text('Preview post')),
      const SizedBox(height: 6),
    ]);
  }

  void _clearPublishStatus() {
    _publishLoadSeq++;
    _publishStatus = null;
    _publishLoading = false;
    _publishMessage = null;
  }

  Future<void> _refreshPublishStatus() async {
    final service = _publishService;
    if (service == null || !_active || _version < 1) return;
    final id = _id, version = _version;
    final seq = ++_publishLoadSeq;
    setState(() { _publishLoading = true; _publishMessage = null; });
    try {
      final result = await service.status(id);
      if (!_active || _id != id || _version != version || seq != _publishLoadSeq) return;
      setState(() => _publishStatus = result);
    } catch (error) {
      if (_active && _id == id && _version == version && seq == _publishLoadSeq) {
        setState(() { _publishStatus = null; _publishMessage = SocialPublishService.userMessage(error); });
      }
    } finally {
      if (_active && _id == id && _version == version && seq == _publishLoadSeq) {
        setState(() => _publishLoading = false);
      }
    }
  }

  bool get _readyToPublish => _version > 0 && !_dirty &&
      _imageId != null && _imageBytes != null && !_imageLoading &&
      _caption.text.trim().isNotEmpty;

  Future<void> _publishPost(String action) async {
    final service = _publishService;
    final status = _publishStatus;
    if (!_active || _busy || _publishLoading || service == null || status == null ||
        status['enabled'] != true) return;
    final id = _id, version = _version;
    final account = status['account'];
    final footer = status['postFooter'] is String ? status['postFooter'] as String : '';
    if (action != 'check') {
      if (!_readyToPublish || account is! Map || account['id'] is! String || account['username'] is! String) return;
      final accountId = account['id'] as String;
      final username = account['username'] as String;
      if (action == 'continue' && (status['draftVersion'] != version || status['targetAccountId'] != accountId)) return;
      FocusScope.of(context).unfocus();
      final confirmed = await showDialog<bool>(context: context, builder: (context) => StreamBuilder<String?>(
        stream: _session.uidChanges,
        initialData: _session.currentUid,
        builder: (context, snapshot) {
          final active = snapshot.data == widget.uid && _active;
          return AlertDialog(
            title: Text(action == 'continue' ? 'Continue publishing?' : 'Publish to @$username?'),
            content: !active ? const Text('Sign in again.') : SizedBox(width: 320,
              child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('@$username', style: const TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),
                AspectRatio(aspectRatio: 1, child: Image.memory(_imageBytes!, fit: BoxFit.contain,
                  errorBuilder: (_, __, ___) => const Text('Image preview unavailable'))),
                const SizedBox(height: 8),
                Text(_caption.text.trim()),
                if (_tags.isNotEmpty) Text(_tags.join(' ')),
                const SizedBox(height: 8),
                const Text('AI-generated illustration.'),
                if (footer.isNotEmpty) ...[const SizedBox(height: 12), Text(footer)],
                const SizedBox(height: 12),
                const Text('This creates a real Instagram feed post, visible according to your Instagram account settings. Your selected image will be briefly accessible to Meta. Review accuracy and confirm you have rights to share it.'),
              ]))),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
              FilledButton(onPressed: active ? () => Navigator.pop(context, true) : null,
                child: const Text('Publish now')),
            ],
          );
        },
      ));
      if (confirmed != true || !_active || _busy || _id != id || _version != version || !_readyToPublish) return;
    }
    final data = <String, dynamic>{'action': action, 'draftId': id};
    if (action != 'check' && account is Map) {
      data.addAll({'confirmed': true, 'expectedVersion': version, 'accountId': account['id'], 'expectedFooter': footer});
    }
    await _run(() async {
      ++_publishLoadSeq;
      setState(() { _publishLoading = false; _publishMessage = null; });
      try {
        final result = await service.publish(data);
        if (!_active || _id != id || _version != version) return;
        setState(() => _publishStatus = result);
        if (result['status'] == 'published') _showMessage('Published to Instagram.');
      } catch (error) {
        if (_active && _id == id && _version == version) {
          // Never leave the Publish Now button active on a lost response.
          setState(() { _publishStatus = null; _publishMessage = SocialPublishService.userMessage(error); });
        }
      }
    }, workingMessage: action == 'check' ? 'Checking Instagram status…' : 'Submitting Instagram post…');
  }

  Widget _publishingSection() {
    final data = _publishStatus;
    final state = data?['status'] as String? ?? 'not_started';
    final account = data?['account'];
    final username = account is Map ? account['username'] as String? : null;
    final authorized = data?['authorized'] == true && username != null;
    final enabled = data?['enabled'] == true;
    final canContinue = account is Map && data?['targetAccountId'] == account['id'] &&
        data?['draftVersion'] == _version;
    String? explanation;
    switch (state) {
      case 'published':
        explanation = 'Published to @${data?['targetUsername'] ?? 'Instagram'}. This draft cannot be published twice.';
        break;
      case 'creating':
      case 'checking':
      case 'publishing':
        explanation = 'A publication request is in progress. Refresh status; do not submit a duplicate.';
        break;
      case 'processing':
        explanation = 'Instagram is preparing your image. Wait about one minute, then continue publishing.';
        break;
      case 'failed':
        explanation = 'This request stopped before publishing. Check permissions or the image, then create a new draft if needed.';
        break;
      case 'unknown':
        explanation = 'Instagram may already have published this post. Check your Instagram profile. A second publish request is blocked.';
        break;
    }
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFF8F3EA), borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFE6DED2)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Instagram publishing', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        if (_version < 1)
          const Text('Save your image and caption as a draft before publishing.')
        else ...[
          if (_publishLoading || (_busy && (_workingMessage?.contains('Instagram') ?? false))) const LinearProgressIndicator(),
          if (_busy && (_workingMessage?.contains('Instagram') ?? false)) Text(_workingMessage!),
          if (_publishMessage != null) Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text(_publishMessage!)),
          if (explanation != null) Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text(explanation, key: const ValueKey('publish-status'))),
          if (data != null && !enabled) const Text('Publishing is disabled for this pilot.'),
          if (data != null && enabled && !authorized && state == 'not_started')
            const Text('Connect an Instagram account with publishing permission. Refresh status after reconnecting.'),
          if (enabled && authorized && state == 'not_started') ...[
            Text('Destination: @$username'),
            Text('${data?['remaining'] ?? 0} pilot publishing requests remaining · No AI credits deducted'),
            if (!_readyToPublish) const Text('Save all edits and ensure the image and caption are ready.'),
            FilledButton.icon(
              key: const ValueKey('publish-now'),
              onPressed: !_busy && !_publishLoading && _readyToPublish && (data?['remaining'] is num && (data!['remaining'] as num) > 0)
                  ? () => _publishPost('start') : null,
              icon: const Icon(Icons.send_outlined), label: const Text('Publish to Instagram'),
            ),
          ],
          if (enabled && authorized && state == 'processing')
            FilledButton.icon(
              onPressed: !_busy && !_publishLoading && _readyToPublish && canContinue ? () => _publishPost('continue') : null,
              icon: const Icon(Icons.send_outlined), label: const Text('Continue publishing'),
            ),
          if (enabled && state == 'unknown')
            OutlinedButton.icon(onPressed: _busy || _publishLoading ? null : () => _publishPost('check'),
              icon: const Icon(Icons.fact_check_outlined), label: const Text('Check Instagram status')),
          OutlinedButton.icon(onPressed: _busy || _publishLoading ? null : _refreshPublishStatus,
            icon: const Icon(Icons.refresh), label: const Text('Refresh publishing status')),
        ],
      ]),
    );
  }

  Widget _field(TextEditingController controller, String label, int max, {int lines = 1}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(controller: controller, enabled: !_busy, maxLength: max, maxLines: lines,
      onChanged: (_) { if (_active) setState(() {}); },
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
        if (_imageService != null) _imageSection(),
        const SizedBox(height: 10),
        FilledButton.icon(onPressed: _busy ? null : _save, icon: const Icon(Icons.save_outlined), label: const Text('Save draft')),
        if (_publishService != null) _publishingSection(),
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
            subtitle: Text('${draft['brandName']} · ${(draft['caption'] as String).trim().isEmpty ? 'Idea only — no caption' : 'Caption saved'}${draft['imageId'] != null ? ' · Image saved' : ''}'),
            onTap: _busy ? null : () => _switchDraft(draft),
            trailing: IconButton(tooltip: 'Delete draft', onPressed: _busy ? null : () => _delete(draft), icon: const Icon(Icons.delete_outline)),
          ),
        const SizedBox(height: 8),
        const Text('Only explicitly approved Instagram feed posts are published. Scheduling and Facebook are not enabled.'),
      ],
    ]);
  }
}
