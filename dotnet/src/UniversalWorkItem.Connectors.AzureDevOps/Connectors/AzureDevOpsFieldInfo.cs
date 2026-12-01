#if NET5_0_OR_GREATER

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Metadata of an additional Azure DevOps field (see AzureDevOpsWorkItemRepository.GetFieldDefinitions).
  /// </summary>
  public sealed class AzureDevOpsFieldInfo {

    private readonly string _ReferenceName;
    private readonly string _DisplayName;
    private readonly string _AdoType;
    private readonly bool _IsWritable;
    private readonly string[] _AllowedValues;

    public AzureDevOpsFieldInfo(string referenceName, string displayName, string adoType, bool isWritable, string[] allowedValues) {
      _ReferenceName = referenceName;
      _DisplayName = displayName;
      _AdoType = adoType;
      _IsWritable = isWritable;

      if (allowedValues == null) {
        _AllowedValues = new string[0];
      }
      else {
        _AllowedValues = allowedValues;
      }

    }

    /// <summary>
    /// The reference name, e.g. 'Custom.Severity' (= key of the field within 'WorkItem.AdditionalFields').
    /// </summary>
    public string ReferenceName {
      get {
        return _ReferenceName;
      }
    }

    /// <summary>
    /// The display name, e.g. 'Severity'.
    /// </summary>
    public string DisplayName {
      get {
        return _DisplayName;
      }
    }

    /// <summary>
    /// The Azure DevOps field type, e.g. 'string', 'integer', 'double', 'boolean', 'dateTime', 'treePath',
    /// 'html', 'plainText' or 'identity' (empty if unknown).
    /// </summary>
    public string AdoType {
      get {
        return _AdoType;
      }
    }

    /// <summary>
    /// True, if the field can be written via the repository (not read-only, not a protected system field).
    /// </summary>
    public bool IsWritable {
      get {
        return _IsWritable;
      }
    }

    /// <summary>
    /// The allowed values (picklist) of the field for the work item type (empty = free values).
    /// </summary>
    public string[] AllowedValues {
      get {
        return _AllowedValues;
      }
    }

  }

}

#endif
